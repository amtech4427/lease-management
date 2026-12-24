ALTER TABLE "cash_flow_item" DROP CONSTRAINT "cash_flow_item_kind";--> statement-breakpoint
ALTER TABLE "document_template" DROP CONSTRAINT "document_template_type";--> statement-breakpoint
ALTER TABLE "lease_contract" DROP CONSTRAINT "lease_contract_status";--> statement-breakpoint
ALTER TABLE "approval_request" ALTER COLUMN "offer_revision_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "cash_flow_item" ADD COLUMN "replaced_by_id" bigint;--> statement-breakpoint
ALTER TABLE "contract_type" ADD COLUMN "amendment_template_id" bigint;--> statement-breakpoint
ALTER TABLE "contract_type" ADD COLUMN "renewal_template_id" bigint;--> statement-breakpoint
ALTER TABLE "contract_type" ADD COLUMN "termination_template_id" bigint;--> statement-breakpoint
ALTER TABLE "term_condition" ADD COLUMN "first_increase_on" date;--> statement-breakpoint
ALTER TABLE "approval_request" ADD COLUMN "contract_version_id" bigint;--> statement-breakpoint
ALTER TABLE "document" ADD COLUMN "contract_version_id" bigint;--> statement-breakpoint
ALTER TABLE "lease_contract_version" ADD COLUMN "kind" varchar(12) DEFAULT 'original' NOT NULL;--> statement-breakpoint
ALTER TABLE "lease_contract_version" ADD COLUMN "status" varchar(10) DEFAULT 'draft' NOT NULL;--> statement-breakpoint
ALTER TABLE "lease_contract_version" ADD COLUMN "effective_from" date;--> statement-breakpoint
ALTER TABLE "lease_contract_version" ADD COLUMN "reason" varchar(1000);--> statement-breakpoint
ALTER TABLE "lease_contract_version" ADD COLUMN "submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "lease_contract_version" ADD COLUMN "submitted_by" bigint;--> statement-breakpoint
-- Contracts that already exist have one version, the signed or cancelled contract itself.
UPDATE "lease_contract_version" v SET "effective_from" = t."start_date", "status" = CASE WHEN v."activated_at" IS NOT NULL THEN 'active' ELSE c."status" END
FROM "term_set" t, "lease_contract" c WHERE t."id" = v."term_set_id" AND c."id" = v."contract_id";--> statement-breakpoint
ALTER TABLE "lease_contract_version" ALTER COLUMN "effective_from" SET NOT NULL;--> statement-breakpoint
UPDATE "document" d SET "contract_version_id" = v."id" FROM "lease_contract_version" v WHERE d."document_type" = 'signed_contract' AND v."contract_id" = d."contract_id";--> statement-breakpoint
ALTER TABLE "cash_flow_item" ADD CONSTRAINT "cash_flow_item_replaced_by_id_term_set_id_fk" FOREIGN KEY ("replaced_by_id") REFERENCES "public"."term_set"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_type" ADD CONSTRAINT "contract_type_amendment_template_id_document_template_id_fk" FOREIGN KEY ("amendment_template_id") REFERENCES "public"."document_template"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_type" ADD CONSTRAINT "contract_type_renewal_template_id_document_template_id_fk" FOREIGN KEY ("renewal_template_id") REFERENCES "public"."document_template"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_type" ADD CONSTRAINT "contract_type_termination_template_id_document_template_id_fk" FOREIGN KEY ("termination_template_id") REFERENCES "public"."document_template"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_contract_version_id_lease_contract_version_id_fk" FOREIGN KEY ("contract_version_id") REFERENCES "public"."lease_contract_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_contract_version_id_lease_contract_version_id_fk" FOREIGN KEY ("contract_version_id") REFERENCES "public"."lease_contract_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lease_contract_version" ADD CONSTRAINT "lease_contract_version_submitted_by_app_user_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approval_request_version_idx" ON "approval_request" USING btree ("contract_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "approval_request_version_open_key" ON "approval_request" USING btree ("contract_version_id") WHERE "approval_request"."status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "lease_contract_version_open_key" ON "lease_contract_version" USING btree ("contract_id") WHERE "lease_contract_version"."status" in ('draft', 'submitted', 'returned', 'approved');--> statement-breakpoint
ALTER TABLE "cash_flow_item" ADD CONSTRAINT "cash_flow_item_replaced" CHECK ("cash_flow_item"."replaced_by_id" is null or ("cash_flow_item"."status" = 'planned' and "cash_flow_item"."replaced_by_id" <> "cash_flow_item"."term_set_id"));--> statement-breakpoint
ALTER TABLE "cash_flow_item" ADD CONSTRAINT "cash_flow_item_kind" CHECK ("cash_flow_item"."item_kind" in ('billing', 'advance_applied', 'advance_returned'));--> statement-breakpoint
ALTER TABLE "document_template" ADD CONSTRAINT "document_template_type" CHECK ("document_template"."document_type" in ('offer_letter', 'contract', 'amendment', 'renewal', 'termination'));--> statement-breakpoint
ALTER TABLE "term_condition" ADD CONSTRAINT "term_condition_first_increase" CHECK ("term_condition"."first_increase_on" is null or ("term_condition"."escalation_kind" is not null and ("term_condition"."valid_from" is null or "term_condition"."first_increase_on" > "term_condition"."valid_from")));--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_subject" CHECK (num_nonnulls("approval_request"."offer_revision_id", "approval_request"."contract_version_id") = 1);--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_version" CHECK (("document"."contract_version_id" is not null) = ("document"."document_type" = 'signed_contract'));--> statement-breakpoint
ALTER TABLE "lease_contract" ADD CONSTRAINT "lease_contract_status" CHECK ("lease_contract"."status" in ('draft', 'active', 'expired', 'terminated', 'cancelled'));--> statement-breakpoint
ALTER TABLE "lease_contract_version" ADD CONSTRAINT "lease_contract_version_kind" CHECK ("lease_contract_version"."kind" in ('original', 'amendment', 'renewal', 'termination') and ("lease_contract_version"."kind" = 'original') = ("lease_contract_version"."version_no" = 1));--> statement-breakpoint
ALTER TABLE "lease_contract_version" ADD CONSTRAINT "lease_contract_version_status" CHECK ("lease_contract_version"."status" in ('draft', 'submitted', 'returned', 'rejected', 'approved', 'active', 'cancelled'));--> statement-breakpoint
ALTER TABLE "lease_contract_version" ADD CONSTRAINT "lease_contract_version_active" CHECK (("lease_contract_version"."status" = 'active') = ("lease_contract_version"."activated_at" is not null));