ALTER TABLE "space" ADD CONSTRAINT "space_building_key" UNIQUE("building_id","id");--> statement-breakpoint
CREATE TABLE "permit" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "permit_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"building_id" bigint NOT NULL,
	"space_id" bigint,
	"permit_type_id" bigint NOT NULL,
	"permit_no" varchar(60) NOT NULL,
	"issued_by" varchar(120),
	"valid_from" date NOT NULL,
	"valid_to" date,
	"replaces_id" bigint,
	"is_closed" boolean DEFAULT false NOT NULL,
	"notes" varchar(1000),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "permit_replaces_id_unique" UNIQUE("replaces_id"),
	CONSTRAINT "permit_key" UNIQUE("building_id","permit_type_id","permit_no","valid_from"),
	CONSTRAINT "permit_period" CHECK ("permit"."valid_to" is null or "permit"."valid_to" >= "permit"."valid_from")
);
--> statement-breakpoint
CREATE TABLE "permit_type" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "permit_type_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" varchar(20) NOT NULL,
	"name" varchar(80) NOT NULL,
	"reminder_days" smallint NOT NULL,
	"is_blocked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "permit_type_code_unique" UNIQUE("code"),
	CONSTRAINT "permit_type_reminder" CHECK ("permit_type"."reminder_days" >= 0)
);
--> statement-breakpoint
ALTER TABLE "document" DROP CONSTRAINT "document_type_known";--> statement-breakpoint
ALTER TABLE "space_allocation" DROP CONSTRAINT "space_allocation_period";--> statement-breakpoint
ALTER TABLE "document" ALTER COLUMN "contract_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "space_allocation" ALTER COLUMN "valid_to" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "document" ADD COLUMN "building_id" bigint;--> statement-breakpoint
ALTER TABLE "document" ADD COLUMN "space_id" bigint;--> statement-breakpoint
ALTER TABLE "document" ADD COLUMN "permit_id" bigint;--> statement-breakpoint
ALTER TABLE "space_allocation" ADD COLUMN "reason" varchar(200);--> statement-breakpoint
ALTER TABLE "space_allocation" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "space_allocation" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "space_allocation" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "permit" ADD CONSTRAINT "permit_building_id_building_id_fk" FOREIGN KEY ("building_id") REFERENCES "public"."building"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permit" ADD CONSTRAINT "permit_permit_type_id_permit_type_id_fk" FOREIGN KEY ("permit_type_id") REFERENCES "public"."permit_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permit" ADD CONSTRAINT "permit_replaces_fk" FOREIGN KEY ("replaces_id") REFERENCES "public"."permit"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permit" ADD CONSTRAINT "permit_space_fk" FOREIGN KEY ("building_id","space_id") REFERENCES "public"."space"("building_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "permit_valid_to_idx" ON "permit" USING btree ("valid_to");--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_building_id_building_id_fk" FOREIGN KEY ("building_id") REFERENCES "public"."building"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_permit_id_permit_id_fk" FOREIGN KEY ("permit_id") REFERENCES "public"."permit"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_building_idx" ON "document" USING btree ("building_id");--> statement-breakpoint
CREATE INDEX "document_space_idx" ON "document" USING btree ("space_id");--> statement-breakpoint
CREATE INDEX "document_permit_idx" ON "document" USING btree ("permit_id");--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_subject" CHECK (num_nonnulls("document"."contract_id", "document"."building_id", "document"."space_id", "document"."permit_id") = 1);--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_type_known" CHECK ("document"."document_type" in ('signed_contract', 'permit', 'floor_plan', 'photo', 'title', 'inspection', 'other'));--> statement-breakpoint
ALTER TABLE "space_allocation" ADD CONSTRAINT "space_allocation_period" CHECK ("space_allocation"."valid_to" >= "space_allocation"."valid_from" and ("space_allocation"."valid_to" is not null or "space_allocation"."kind" = 'unavailable'));