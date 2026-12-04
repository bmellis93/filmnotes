-- AlterTable
ALTER TABLE "Comment" ADD COLUMN     "clientId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Comment_clientId_key" ON "Comment"("clientId");
