import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { hash } from 'bcryptjs';
import postgres from '@prisma/orm-postgres/runtime';

const contractJson = JSON.parse(
  fs.readFileSync(path.resolve('src/prisma/contract.json'), 'utf8'),
);
const db = await postgres({ contractJson, url: process.env.DATABASE_URL });

const email = 'craft-test@example.com';
const existing = await db.orm.public.User.first({ email });
if (existing) {
  // 仓库的 persist 单测曾往这行写过占位密码（`ci-only-placeholder`），本机先跑
  // `npm test` 再跑 e2e 时 12 个规格就全灭在登录上。种子脚本顺手把非 bcrypt
  // 长度的旧值修回真哈希：幂等之外再加一道自愈。
  if (typeof existing.password !== 'string' || existing.password.length !== 60) {
    await db.orm.public.User.where({ id: existing.id }).update({
      password: await hash('test1234', 12),
    });
    console.log('repaired placeholder password for:', existing.id);
  } else {
    console.log('already exists:', existing.id);
  }
} else {
  const row = await db.orm.public.User.create({
    id: crypto.randomUUID(),
    email,
    password: await hash('test1234', 12),
    name: 'Craft Test',
  });
  console.log('created:', row.id);
}
process.exit(0);