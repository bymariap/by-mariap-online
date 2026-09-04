import { mockDeep, mockReset } from "jest-mock-extended";
import { ConflictException, NotFoundException } from "@nestjs/common";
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
    const result = await (svc.update as any)("p1", { stockQuantity: next, name: "Renamed", categoryIds: ["c2"] }, "server-user");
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
    await (svc.update as any)("p1", { stockQuantity: 10 }, "server-user");
    expect(tx.inventoryMovement.create).not.toHaveBeenCalled();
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
