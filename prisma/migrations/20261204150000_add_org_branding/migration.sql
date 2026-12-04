-- AlterTable
ALTER TABLE "Org" ADD COLUMN     "brandAccentColor" TEXT,
ADD COLUMN     "brandHideFilmNotes" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "brandLogoDarkKey" TEXT,
ADD COLUMN     "brandLogoDarkUrl" TEXT,
ADD COLUMN     "brandLogoLightKey" TEXT,
ADD COLUMN     "brandLogoLightUrl" TEXT,
ADD COLUMN     "brandStudioName" TEXT,
ADD COLUMN     "brandWelcomeMessage" TEXT;
