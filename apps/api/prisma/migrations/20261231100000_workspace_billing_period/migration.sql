ALTER TABLE "Workspace" ADD COLUMN "billingPeriod" TEXT
  CHECK ("billingPeriod" IN ('monthly', 'yearly'));
