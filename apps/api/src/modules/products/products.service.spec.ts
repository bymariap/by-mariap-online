import { mockDeep, mockReset } from "jest-mock-extended";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { UpdateProductDto } from "./dto/update-product.dto";
import { PrismaService } from "../../prisma/prisma.service";
import { ProductsService } from "./products.service";

const prisma = mockDeep<PrismaService>();
const svc = new ProductsService(prisma);

const productRow = {
  id: "p1",
  name: "X",
  slug: "x",
  description: null,
  priceCop: 50000,
  stockQuantity: 10,
  imageUrls: [],
  status: "draft",
  categories: [{ category: { id: "c1", name: "Cejas", slug: "cejas" } }],
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe("ProductsService", () => {
  beforeEach(() => mockReset(prisma));

  it("creates a product with category links", async () => {
    (prisma.product as any).create.mockResolvedValueOnce(productRow);
    const out = await svc.create({
      name: "X",
      slug: "x",
      priceCop: 50000,
      stockQuantity: 10,
      imageUrls: [],
      categoryIds: ["c1"],
      status: "draft" as any,
    });
    expect(out.categories[0].slug).toBe("cejas");
    const call = (prisma.product.create as jest.Mock).mock.calls[0][0];
    expect(call.data.categories.create).toEqual([{ categoryId: "c1" }]);
  });

  it("rejects duplicate slug as 409", async () => {
    (prisma.product as any).create.mockRejectedValueOnce(
      Object.assign(new Error(), { code: "P2002" }),
    );
    await expect(
      svc.create({
        name: "X",
        slug: "x",
        priceCop: 1,
        stockQuantity: 0,
        imageUrls: [],
        categoryIds: [],
        status: "draft" as any,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("updates replaces categories atomically", async () => {
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => {
      const tx = {
        productCategory: { deleteMany: jest.fn().mockResolvedValue({}) },
        product: { update: jest.fn().mockResolvedValueOnce(productRow) },
      };
      return fn(tx);
    });
    const out = await svc.update("p1", { categoryIds: ["c2"] });
    expect(out.id).toBe("p1");
  });

  it.each([{ next: 14, delta: 4 }, { next: 3, delta: -7 }])("audits absolute adjustment to $next after locking and rereading", async ({ next, delta }) => {
    const order: string[] = [];
    const tx = {
      $queryRaw: jest.fn().mockImplementation(async () => { order.push("lock"); return [{ id: "p1" }]; }),
      product: {
        findUnique: jest.fn().mockImplementation(async () => { order.push("read"); return productRow; }),
        update: jest.fn().mockImplementation(async ({ data }) => { order.push("update"); return { ...productRow, ...data, categories: [] }; }),
      },
      productCategory: { deleteMany: jest.fn() },
      inventoryMovement: { create: jest.fn() },
    };
    (prisma.$transaction as any).mockImplementationOnce((fn: any) => fn(tx));
    const result = await (svc.update as any)("p1", { stockQuantity: next, expectedStockQuantity: 10, name: "Renamed", categoryIds: ["c2"] }, "server-user");
    expect(order).toEqual(["lock", "read", "update"]);
    expect(result).toMatchObject({ stockQuantity: next, name: "Renamed", priceCop: 50000 });
    expect(tx.product.update).toHaveBeenCalledWith(expect.objectContaining({ data: {
      stockQuantity: next, name: "Renamed", categories: { create: [{ categoryId: "c2" }] },
    } }));
    expect(tx.inventoryMovement.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      productId: "p1", orderId: null, type: "manual_adjustment", quantity: Math.abs(delta), delta,
      actorId: "server-user", reason: "Admin product stock adjustment",
    }) });
  });

  it("does not audit unchanged stock", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "p1" }]),
      product: { findUnique: jest.fn().mockResolvedValue(productRow), update: jest.fn().mockResolvedValue(productRow) },
      inventoryMovement: { create: jest.fn() },
    };
    (prisma.$transaction as any).mockImplementationOnce((fn: any) => fn(tx));
    await (svc.update as any)("p1", { stockQuantity: 10, expectedStockQuantity: 10 }, "server-user");
    expect(tx.inventoryMovement.create).not.toHaveBeenCalled();
  });

  describe("optimistic stock concurrency", () => {
    const makeTx = () => ({
      $queryRaw: jest.fn().mockResolvedValue([{ id: "p1" }]),
      product: {
        findUnique: jest.fn().mockResolvedValue(productRow),
        update: jest.fn().mockImplementation(async ({ data }) => ({ ...productRow, ...data, categories: [] })),
      },
      productCategory: { deleteMany: jest.fn() },
      inventoryMovement: { create: jest.fn() },
    });

    it("throws 409 STOCK_CHANGED and writes nothing when the expected stock is stale", async () => {
      const tx = makeTx();
      (prisma.$transaction as any).mockImplementationOnce((fn: any) => fn(tx));
      const err: any = await svc.update("p1", { stockQuantity: 12, expectedStockQuantity: 8 }, "server-user").catch((e) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(err.getStatus()).toBe(409);
      expect(err.getResponse()).toEqual({ code: "STOCK_CHANGED", currentStockQuantity: 10 });
      expect(tx.product.update).not.toHaveBeenCalled();
      expect(tx.productCategory.deleteMany).not.toHaveBeenCalled();
      expect(tx.inventoryMovement.create).not.toHaveBeenCalled();
    });

    it("applies the change and audits the movement when the expected stock matches", async () => {
      const tx = makeTx();
      (prisma.$transaction as any).mockImplementationOnce((fn: any) => fn(tx));
      const out = await svc.update("p1", { stockQuantity: 12, expectedStockQuantity: 10 }, "server-user");
      expect(out.stockQuantity).toBe(12);
      expect(tx.product.update).toHaveBeenCalledWith(expect.objectContaining({ data: { stockQuantity: 12 } }));
      expect(tx.inventoryMovement.create).toHaveBeenCalledWith({ data: expect.objectContaining({ delta: 2, quantity: 2 }) });
    });

    it("rejects stockQuantity without expectedStockQuantity", async () => {
      await expect(svc.update("p1", { stockQuantity: 12 }, "server-user")).rejects.toBeInstanceOf(BadRequestException);
    });

    it("DTO validation requires expectedStockQuantity when stockQuantity is present", async () => {
      const errors = await validate(plainToInstance(UpdateProductDto, { stockQuantity: 5 }));
      expect(errors.map((e) => e.property)).toEqual(["expectedStockQuantity"]);
      expect(await validate(plainToInstance(UpdateProductDto, { stockQuantity: 5, expectedStockQuantity: -1 }))).toHaveLength(1);
      expect(await validate(plainToInstance(UpdateProductDto, { stockQuantity: 5, expectedStockQuantity: 1.5 }))).toHaveLength(1);
      expect(await validate(plainToInstance(UpdateProductDto, { stockQuantity: 5, expectedStockQuantity: 5 }))).toHaveLength(0);
      expect(await validate(plainToInstance(UpdateProductDto, { name: "Only name" }))).toHaveLength(0);
    });
  });

  it("rejects a stock change without an authenticated actor", async () => {
    await expect(svc.update("p1", { stockQuantity: 1 })).rejects.toThrow();
  });

  it("filters public list to published only", async () => {
    (prisma.product as any).findMany.mockResolvedValueOnce([productRow]);
    await svc.findPublic({});
    const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
    expect(call.where.status).toBe("published");
  });

  it("admin list includes all statuses", async () => {
    (prisma.product as any).findMany.mockResolvedValueOnce([productRow]);
    await svc.findAdmin({});
    const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
    expect(call.where.status).toBeUndefined();
  });

  it("throws 404 on findBySlug missing", async () => {
    (prisma.product as any).findUnique.mockResolvedValueOnce(null);
    await expect(svc.findBySlug("nope")).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
