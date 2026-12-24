DROP INDEX "app_user_email_key";--> statement-breakpoint
ALTER TABLE "app_user" ALTER COLUMN "password_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "app_user" ADD COLUMN "is_platform" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "app_user_email_key" ON "app_user" USING btree (lower("email"),"is_platform");--> statement-breakpoint
ALTER TABLE "app_user" ADD CONSTRAINT "app_user_password" CHECK ("app_user"."is_platform" = ("app_user"."password_hash" is null));