CREATE TABLE "approval_plan" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "approval_plan_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"offer_revision_id" bigint,
	"contract_version_id" bigint,
	"workflow_id" bigint NOT NULL,
	"changed_by" bigint NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_plan_offer_revision_id_unique" UNIQUE("offer_revision_id"),
	CONSTRAINT "approval_plan_contract_version_id_unique" UNIQUE("contract_version_id"),
	CONSTRAINT "approval_plan_subject" CHECK (num_nonnulls("approval_plan"."offer_revision_id", "approval_plan"."contract_version_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "approval_plan_step" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "approval_plan_step_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"stage_no" smallint NOT NULL,
	"position" smallint NOT NULL,
	"name" varchar(80) NOT NULL,
	"role_id" bigint,
	"user_id" bigint,
	"minimum_amount" numeric(19, 4),
	"is_mandatory" boolean DEFAULT true NOT NULL,
	"plan_id" bigint NOT NULL,
	"source_key" uuid,
	CONSTRAINT "approval_plan_step_source" UNIQUE("plan_id","source_key"),
	CONSTRAINT "approval_plan_step_place" UNIQUE("plan_id","stage_no","position"),
	CONSTRAINT "approval_plan_step_decider" CHECK (num_nonnulls("approval_plan_step"."role_id", "approval_plan_step"."user_id") = 1),
	CONSTRAINT "approval_plan_step_minimum" CHECK ("approval_plan_step"."minimum_amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "workflow" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "workflow_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"company_code_id" bigint NOT NULL,
	"name" varchar(80) NOT NULL,
	"subject_kind" varchar(12),
	"contract_type_id" bigint,
	"status" varchar(10) DEFAULT 'draft' NOT NULL,
	"replaces_id" bigint,
	"activated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "workflow_status" CHECK ("workflow"."status" in ('draft', 'active', 'retired')),
	CONSTRAINT "workflow_kind" CHECK ("workflow"."subject_kind" in ('offer', 'amendment', 'renewal', 'termination'))
);
--> statement-breakpoint
CREATE TABLE "workflow_step" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "workflow_step_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"stage_no" smallint NOT NULL,
	"position" smallint NOT NULL,
	"name" varchar(80) NOT NULL,
	"role_id" bigint,
	"user_id" bigint,
	"minimum_amount" numeric(19, 4),
	"is_mandatory" boolean DEFAULT true NOT NULL,
	"workflow_id" bigint NOT NULL,
	"step_key" uuid DEFAULT gen_random_uuid() NOT NULL,
	CONSTRAINT "workflow_step_key" UNIQUE("workflow_id","step_key"),
	CONSTRAINT "workflow_step_place" UNIQUE("workflow_id","stage_no","position"),
	CONSTRAINT "workflow_step_decider" CHECK (num_nonnulls("workflow_step"."role_id", "workflow_step"."user_id") = 1),
	CONSTRAINT "workflow_step_minimum" CHECK ("workflow_step"."minimum_amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "approval_request_step" DROP CONSTRAINT "approval_request_step_status";--> statement-breakpoint
ALTER TABLE "approval_request_step" ALTER COLUMN "role_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "approval_request" ADD COLUMN "workflow_id" bigint;--> statement-breakpoint
ALTER TABLE "approval_request" ADD COLUMN "differences" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "approval_request_step" ADD COLUMN "stage_no" smallint;--> statement-breakpoint
ALTER TABLE "approval_request_step" ADD COLUMN "name" varchar(80);--> statement-breakpoint
-- Requests keep their steps, one after another. Steps nobody decided before a request ended are closed with it.
UPDATE "approval_request_step" s SET "stage_no" = s."step_no", "name" = r."name" FROM "role" r WHERE r."id" = s."role_id";--> statement-breakpoint
UPDATE "approval_request_step" s SET "status" = 'cancelled', "decided_at" = coalesce(q."decided_at", now()) FROM "approval_request" q WHERE q."id" = s."request_id" AND q."status" <> 'open' AND s."status" = 'open';--> statement-breakpoint
ALTER TABLE "approval_request_step" ALTER COLUMN "stage_no" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "approval_request_step" ALTER COLUMN "name" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "approval_request_step" ADD COLUMN "user_id" bigint;--> statement-breakpoint
ALTER TABLE "approval_request_step" ADD COLUMN "is_mandatory" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "approval_request_step" ADD COLUMN "is_added" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "approval_plan" ADD CONSTRAINT "approval_plan_offer_revision_id_lease_offer_revision_id_fk" FOREIGN KEY ("offer_revision_id") REFERENCES "public"."lease_offer_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_plan" ADD CONSTRAINT "approval_plan_contract_version_id_lease_contract_version_id_fk" FOREIGN KEY ("contract_version_id") REFERENCES "public"."lease_contract_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_plan" ADD CONSTRAINT "approval_plan_workflow_id_workflow_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflow"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_plan" ADD CONSTRAINT "approval_plan_changed_by_app_user_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_plan_step" ADD CONSTRAINT "approval_plan_step_role_id_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."role"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_plan_step" ADD CONSTRAINT "approval_plan_step_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_plan_step" ADD CONSTRAINT "approval_plan_step_plan_id_approval_plan_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."approval_plan"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow" ADD CONSTRAINT "workflow_company_code_id_company_code_id_fk" FOREIGN KEY ("company_code_id") REFERENCES "public"."company_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow" ADD CONSTRAINT "workflow_contract_type_id_contract_type_id_fk" FOREIGN KEY ("contract_type_id") REFERENCES "public"."contract_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow" ADD CONSTRAINT "workflow_replaces_id_workflow_id_fk" FOREIGN KEY ("replaces_id") REFERENCES "public"."workflow"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_step" ADD CONSTRAINT "workflow_step_role_id_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."role"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_step" ADD CONSTRAINT "workflow_step_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_step" ADD CONSTRAINT "workflow_step_workflow_id_workflow_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflow"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_active_key" ON "workflow" USING btree ("company_code_id",coalesce("subject_kind", ''),coalesce("contract_type_id", 0)) WHERE "workflow"."status" = 'active';--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_workflow_id_workflow_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflow"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_request_step" ADD CONSTRAINT "approval_request_step_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_request_step" ADD CONSTRAINT "approval_request_step_decider" CHECK (num_nonnulls("approval_request_step"."role_id", "approval_request_step"."user_id") = 1);--> statement-breakpoint
ALTER TABLE "approval_request_step" ADD CONSTRAINT "approval_request_step_status" CHECK ("approval_request_step"."status" in ('open', 'approved', 'returned', 'rejected', 'cancelled'));--> statement-breakpoint
-- The steps of each company code become its workflow for everything: the same people, one after another. approval_step stays for one release.
INSERT INTO "workflow" ("company_code_id", "name", "status", "activated_at") SELECT "id", 'Standard approval', 'active', now() FROM "company_code";--> statement-breakpoint
INSERT INTO "workflow_step" ("workflow_id", "stage_no", "position", "name", "role_id", "minimum_amount")
	SELECT w."id", row_number() OVER (PARTITION BY w."id" ORDER BY s."step_no"), 1, r."name", s."role_id", s."minimum_amount" FROM "approval_step" s JOIN "workflow" w ON w."company_code_id" = s."company_code_id" JOIN "role" r ON r."id" = s."role_id";--> statement-breakpoint
-- Nothing could be submitted where no steps were set up. There an administrator approves now.
INSERT INTO "workflow_step" ("workflow_id", "stage_no", "position", "name", "role_id") SELECT w."id", 1, 1, r."name", r."id" FROM "workflow" w JOIN "role" r ON r."code" = 'ADMIN' WHERE NOT EXISTS (SELECT 1 FROM "workflow_step" s WHERE s."workflow_id" = w."id");--> statement-breakpoint
INSERT INTO "role_permission" ("role_id", "permission") SELECT r."id", p FROM "role" r, unnest(array['workflow.manage', 'workflow.edit']) p WHERE r."code" = 'ADMIN' OR (r."code" = 'LEASING_MANAGER' AND p = 'workflow.edit') ON CONFLICT DO NOTHING;