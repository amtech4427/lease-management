CREATE TABLE "installation_setting" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"erp_enabled" boolean DEFAULT false NOT NULL,
	"erp_from" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "installation_setting_one_row" CHECK ("installation_setting"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "document_type" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "document_type_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" varchar(20) NOT NULL,
	"name" varchar(80) NOT NULL,
	"for_contracts" boolean DEFAULT false NOT NULL,
	"for_buildings" boolean DEFAULT false NOT NULL,
	"for_spaces" boolean DEFAULT false NOT NULL,
	"for_permits" boolean DEFAULT false NOT NULL,
	"is_blocked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "document_type_code_unique" UNIQUE("code"),
	CONSTRAINT "document_type_signed" CHECK ("document_type"."code" <> 'SIGNED_CONTRACT' or ("document_type"."for_contracts" and not "document_type"."for_buildings" and not "document_type"."for_spaces" and not "document_type"."for_permits" and not "document_type"."is_blocked"))
);
--> statement-breakpoint
ALTER TABLE "document" DROP CONSTRAINT "document_type_known";--> statement-breakpoint
ALTER TABLE "document" DROP CONSTRAINT "document_version";--> statement-breakpoint
-- The types that were built in become records an administrator can add to.
INSERT INTO document_type (code, name, for_contracts, for_buildings, for_spaces, for_permits) VALUES
  ('SIGNED_CONTRACT', 'Signed copy', true, false, false, false),
  ('PERMIT', 'Permit', false, false, false, true),
  ('FLOOR_PLAN', 'Floor plan', false, true, true, false),
  ('PHOTO', 'Photo', false, true, true, false),
  ('TITLE', 'Title or deed', false, true, false, false),
  ('INSPECTION', 'Inspection report', false, true, true, true),
  ('OTHER', 'Other', true, true, true, true);--> statement-breakpoint
UPDATE document SET document_type = upper(document_type);--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_document_type_document_type_code_fk" FOREIGN KEY ("document_type") REFERENCES "public"."document_type"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_version" CHECK (("document"."contract_version_id" is not null) = ("document"."document_type" = 'SIGNED_CONTRACT'));--> statement-breakpoint
-- An installation that already works with an ERP goes on doing so. New ones start without.
INSERT INTO installation_setting (id, erp_enabled) SELECT 1, exists (SELECT 1 FROM export_batch) OR exists (SELECT 1 FROM api_client);--> statement-breakpoint
-- Reports are open to everyone who may see what they show. What is left is managing the shared ones.
DELETE FROM role_permission WHERE permission = 'report.read';--> statement-breakpoint
UPDATE role_permission SET permission = 'report.manage' WHERE permission = 'report.write';
