CREATE TABLE "report" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "report_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" varchar(120) NOT NULL,
	"description" varchar(500),
	"source" varchar(40) NOT NULL,
	"definition" jsonb NOT NULL,
	"is_shared" boolean DEFAULT false NOT NULL,
	"owner_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "report_reachable" CHECK ("report"."is_shared" or "report"."owner_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "report" ADD CONSTRAINT "report_owner_id_app_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "report_shared_name_key" ON "report" USING btree (lower("name")) WHERE "report"."is_shared";--> statement-breakpoint
CREATE INDEX "report_owner_idx" ON "report" USING btree ("owner_id");