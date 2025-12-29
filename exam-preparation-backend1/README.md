# exam-backend

Backend-only project for students to upload PDFs and notes, organized by courses. TypeScript + Express + Prisma.

## Prereqs
- Node 18+
- PostgreSQL 14+ (or switch to SQLite in `schema.prisma` for quick try)

## Setup
```bash
cp .env.example .env
# Edit .env for your DB creds

npm i
npx prisma generate
npx prisma migrate dev --name init
npm run dev