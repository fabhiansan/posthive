-- A connect flow (LinkedIn Pages) keeps its encrypted pick here between the OAuth callback and the person's choice.
ALTER TABLE "OAuthState" ADD COLUMN "data" TEXT;
