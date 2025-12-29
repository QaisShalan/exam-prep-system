import dotenv from "dotenv";

dotenv.config();

const required = (name: string, fallback?: string) => {
  const v = process.env[name] ?? fallback;
  if (!v) throw new Error(`Missing env var: ${name}`);
  return v;
};

export const env = {
  NODE_ENV: process.env.NODE_ENV ?? "development",
  PORT: parseInt(process.env.PORT ?? "4000", 10),
  DATABASE_URL: required("DATABASE_URL"),
  JWT_SECRET: required("JWT_SECRET"),
  UPLOAD_DIR: required("UPLOAD_DIR", "./uploads"),
  GOOGLE_API_KEY: process.env.GOOGLE_API_KEY ?? "",
};
