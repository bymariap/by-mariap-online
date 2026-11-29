import { PrismaClient } from "@prisma/client";
import bcrypt from "bcrypt";

const prisma = new PrismaClient();

const PERMISSIONS: string[] = [
  "*",
  // users
  "users:read",
  "users:write",
  // rbac
  "rbac:read",
  "rbac:write",
  // products (defined for later phases, seeded now so role mapping is stable)
  "products:read",
  "products:write",
  // media
  "media:write",
  // orders
  "orders:read",
  "orders:read:own",
  "orders:write",
  "orders:write:status",
  "orders:write:cancel",
  "orders:write:refund",
  // invoices
  "invoices:read",
  // analytics
  "analytics:read",
  // customers
  "customers:read",
  // me
  "me:read",
  "me:write",
  // cart
  "cart:read:own",
  "cart:write:own",
  // appointments
  "appointments:read",
  "appointments:read:own",
  "appointments:write",
  "appointments:write:own",
  // availability
  "availability:read",
  "availability:write",
  "availability:write:own",
  // services
  "services:read",
  "services:write",
  // client-record
  "client-record:read:own_assigned",
  "client-record:write:own_assigned",
];

const ROLE_PERMS: Record<string, string[]> = {
  admin: ["*"],
  finance: [
    "orders:read",
    "orders:write:status",
    "invoices:read",
    "analytics:read",
    "customers:read",
  ],
  specialist: [
    "appointments:read:own",
    "appointments:write:own",
    "availability:write:own",
    "client-record:read:own_assigned",
    "client-record:write:own_assigned",
    "services:read",
  ],
  customer: [
    "cart:read:own",
    "cart:write:own",
    "orders:read:own",
    "appointments:read:own",
    "appointments:write:own",
    "me:read",
    "me:write",
  ],
};

async function main() {
  for (const key of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { key },
      update: {},
      create: { key },
    });
  }

  for (const roleName of Object.keys(ROLE_PERMS)) {
    const role = await prisma.role.upsert({
      where: { name: roleName },
      update: {},
      create: { name: roleName },
    });
    const perms = await prisma.permission.findMany({
      where: { key: { in: ROLE_PERMS[roleName] } },
    });
    await prisma.rolePermission.deleteMany({ where: { roleId: role.id } });
    await prisma.rolePermission.createMany({
      data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })),
      skipDuplicates: true,
    });
  }

  const adminRole = await prisma.role.findUniqueOrThrow({
    where: { name: "admin" },
  });
  const email = process.env.SEED_ADMIN_EMAIL!;
  const pw = process.env.SEED_ADMIN_PASSWORD!;
  if (!email || !pw)
    throw new Error("SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD required");
  await prisma.user.upsert({
    where: { email },
    update: {},
    create: {
      email,
      fullName: "Admin",
      roleId: adminRole.id,
      passwordHash: await bcrypt.hash(pw, 12),
    },
  });
  if (process.env.SEED_DEMO_DATA === "true") {
    const cats = [
      { name: "Cejas", slug: "cejas" },
      { name: "Pestañas", slug: "pestanas" },
      { name: "Cuidado en casa", slug: "cuidado-casa" },
    ];
    for (const c of cats) {
      await prisma.category.upsert({
        where: { slug: c.slug },
        update: {},
        create: c,
      });
    }
    const cejas = await prisma.category.findUniqueOrThrow({
      where: { slug: "cejas" },
    });
    const casa = await prisma.category.findUniqueOrThrow({
      where: { slug: "cuidado-casa" },
    });

    const products = [
      {
        name: "Sérum fortalecedor de cejas",
        slug: "serum-cejas",
        priceCop: 65000,
        categoryIds: [cejas.id, casa.id],
      },
      {
        name: "Pinzas profesionales",
        slug: "pinzas-pro",
        priceCop: 45000,
        categoryIds: [cejas.id],
      },
      {
        name: "Aceite reparador pestañas",
        slug: "aceite-pestanas",
        priceCop: 55000,
        categoryIds: [casa.id],
      },
    ];
    for (const p of products) {
      const existing = await prisma.product.findUnique({
        where: { slug: p.slug },
      });
      if (existing) continue;
      await prisma.product.create({
        data: {
          name: p.name,
          slug: p.slug,
          priceCop: p.priceCop,
          stockQuantity: 20,
          imageUrls: [],
          status: "published",
          categories: {
            create: p.categoryIds.map((id) => ({ categoryId: id })),
          },
        },
      });
    }
  }

  const zoneCount = await prisma.shippingZone.count();
  if (zoneCount === 0) {
    await prisma.shippingZone.createMany({
      data: [
        {
          name: "Medellín área metropolitana",
          cities: [
            "Medellín",
            "Envigado",
            "Itagüí",
            "Sabaneta",
            "La Estrella",
            "Bello",
          ],
          priceCop: 10000,
          isPickup: false,
        },
        {
          name: "Recogida en tienda",
          cities: [],
          priceCop: 0,
          isPickup: true,
        },
      ],
    });
  }

  await prisma.service.upsert({
    where: { slug: 'diseno-cejas' },
    update: {},
    create: {
      name: 'Diseño de Cejas',
      slug: 'diseno-cejas',
      description: 'Diseño profesional de cejas adaptado a tu rostro. Duración aproximada 45 minutos.',
      durationMinutes: 45,
      priceCop: 50000,
      status: 'published',
    },
  });

  console.log("seed: ok");
}

main().finally(() => prisma.$disconnect());
