import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { UpdateMeDto } from './dto/update-me.dto';
import { hashPassword } from '../../common/crypto/password';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';

function withoutPasswordHash<T extends object>(user: T): Omit<T, 'passwordHash'> {
  const { passwordHash: ignoredPasswordHash, ...safeUser } = user as T & {
    passwordHash?: unknown;
  };
  void ignoredPasswordHash;
  return safeUser;
}

@Injectable()
export class UsersService {
  constructor(private prisma: PrismaService) {}

  async findMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        role: {
          include: {
            permissions: {
              include: { permission: true },
            },
          },
        },
        specialist: true,
      },
    });
    if (!user) throw new NotFoundException();

    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      role: {
        id: user.role.id,
        name: user.role.name,
      },
      specialist: user.specialist
        ? {
            id: user.specialist.id,
            bio: user.specialist.bio,
            specialties: user.specialist.specialties,
            avatarUrl: user.specialist.avatarUrl,
          }
        : null,
      permissions: user.role.permissions.map(({ permission }) => permission.key),
    };
  }

  async updateMe(userId: string, dto: UpdateMeDto) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { fullName: dto.fullName, phone: dto.phone },
    });
    return this.findMe(userId);
  }

  async findAll() {
    const users = await this.prisma.user.findMany({
      include: { role: true },
      omit: { passwordHash: true },
    });
    return users.map((user) => withoutPasswordHash(user));
  }

  async findById(id: string) {
    const u = await this.prisma.user.findUnique({
      where: { id },
      include: { role: true },
      omit: { passwordHash: true },
    });
    if (!u) throw new NotFoundException();
    return withoutPasswordHash(u);
  }

  async create(dto: CreateUserDto) {
    const u = await this.prisma.user.create({
      data: {
        email: dto.email,
        passwordHash: await hashPassword(dto.password),
        fullName: dto.fullName,
        phone: dto.phone,
        roleId: dto.roleId,
      },
      include: { role: true },
      omit: { passwordHash: true },
    });
    return withoutPasswordHash(u);
  }

  async update(id: string, dto: UpdateUserDto) {
    const u = await this.prisma.user.update({
      where: { id },
      data: { fullName: dto.fullName, phone: dto.phone, roleId: dto.roleId },
      include: { role: true },
      omit: { passwordHash: true },
    });
    return withoutPasswordHash(u);
  }

  async remove(id: string) {
    await this.prisma.user.delete({ where: { id } });
  }
}
