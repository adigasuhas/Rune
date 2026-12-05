-- Whether finishing a task asks for a reflection: an account-wide default
-- (on, as before) and an optional per-project override (null = follow it).
ALTER TABLE "Setting" ADD COLUMN "askReflection" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Project" ADD COLUMN "askReflection" BOOLEAN;
