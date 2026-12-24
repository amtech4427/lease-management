CREATE TABLE "approval_request" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "approval_request_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"company_code_id" bigint NOT NULL,
	"offer_revision_id" bigint NOT NULL,
	"amount" numeric(19, 4) NOT NULL,
	"status" varchar(10) DEFAULT 'open' NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "approval_request_offer_revision_id_unique" UNIQUE("offer_revision_id"),
	CONSTRAINT "approval_request_status" CHECK ("approval_request"."status" in ('open', 'approved', 'returned', 'rejected', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "approval_request_step" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "approval_request_step_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"request_id" bigint NOT NULL,
	"step_no" smallint NOT NULL,
	"role_id" bigint NOT NULL,
	"status" varchar(10) DEFAULT 'open' NOT NULL,
	"decided_by" bigint,
	"decided_at" timestamp with time zone,
	"comment" varchar(1000),
	CONSTRAINT "approval_request_step_key" UNIQUE("request_id","step_no"),
	CONSTRAINT "approval_request_step_person_key" UNIQUE("request_id","decided_by"),
	CONSTRAINT "approval_request_step_status" CHECK ("approval_request_step"."status" in ('open', 'approved', 'returned', 'rejected')),
	CONSTRAINT "approval_request_step_decided" CHECK (("approval_request_step"."status" = 'open') = ("approval_request_step"."decided_at" is null))
);
--> statement-breakpoint
CREATE TABLE "approval_step" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "approval_step_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"company_code_id" bigint NOT NULL,
	"step_no" smallint NOT NULL,
	"role_id" bigint NOT NULL,
	"minimum_amount" numeric(19, 4),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "approval_step_key" UNIQUE("company_code_id","step_no"),
	CONSTRAINT "approval_step_no" CHECK ("approval_step"."step_no" between 1 and 20),
	CONSTRAINT "approval_step_minimum" CHECK ("approval_step"."minimum_amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "document" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "document_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"company_code_id" bigint NOT NULL,
	"contract_id" bigint NOT NULL,
	"document_type" varchar(20) NOT NULL,
	"file_name" varchar(160) NOT NULL,
	"media_type" varchar(100) NOT NULL,
	"size" integer NOT NULL,
	"storage_key" varchar(40) NOT NULL,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"uploaded_by" bigint,
	CONSTRAINT "document_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "document_type_known" CHECK ("document"."document_type" in ('signed_contract', 'other'))
);
--> statement-breakpoint
CREATE TABLE "issued_document" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "issued_document_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"offer_revision_id" bigint,
	"contract_version_id" bigint,
	"html" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issued_document_offer_revision_id_unique" UNIQUE("offer_revision_id"),
	CONSTRAINT "issued_document_contract_version_id_unique" UNIQUE("contract_version_id"),
	CONSTRAINT "issued_document_subject" CHECK (num_nonnulls("issued_document"."offer_revision_id", "issued_document"."contract_version_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "lease_contract" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "lease_contract_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"company_code_id" bigint NOT NULL,
	"code" varchar(20) NOT NULL,
	"partner_id" bigint NOT NULL,
	"contract_type_id" bigint NOT NULL,
	"offer_id" bigint NOT NULL,
	"status" varchar(12) DEFAULT 'draft' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "lease_contract_offer_id_unique" UNIQUE("offer_id"),
	CONSTRAINT "lease_contract_code_key" UNIQUE("company_code_id","code"),
	CONSTRAINT "lease_contract_status" CHECK ("lease_contract"."status" in ('draft', 'active', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "lease_contract_version" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "lease_contract_version_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"contract_id" bigint NOT NULL,
	"version_no" smallint NOT NULL,
	"is_current" boolean DEFAULT true NOT NULL,
	"term_set_id" bigint NOT NULL,
	"total_rent" numeric(19, 4) NOT NULL,
	"notes" varchar(2000),
	"signed_on" date,
	"activated_at" timestamp with time zone,
	"activated_by" bigint,
	CONSTRAINT "lease_contract_version_term_set_id_unique" UNIQUE("term_set_id"),
	CONSTRAINT "lease_contract_version_key" UNIQUE("contract_id","version_no"),
	CONSTRAINT "lease_contract_version_signed" CHECK ("lease_contract_version"."activated_at" is null or "lease_contract_version"."signed_on" is not null)
);
--> statement-breakpoint
CREATE TABLE "space_allocation" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "space_allocation_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"space_id" bigint NOT NULL,
	"valid_from" date NOT NULL,
	"valid_to" date NOT NULL,
	"kind" varchar(12) NOT NULL,
	"offer_id" bigint,
	"contract_id" bigint,
	CONSTRAINT "space_allocation_period" CHECK ("space_allocation"."valid_to" >= "space_allocation"."valid_from"),
	CONSTRAINT "space_allocation_kind" CHECK (("space_allocation"."kind" = 'reserved' and ("space_allocation"."offer_id" is not null or "space_allocation"."contract_id" is not null))
      or ("space_allocation"."kind" = 'leased' and "space_allocation"."contract_id" is not null) or "space_allocation"."kind" = 'unavailable')
);
--> statement-breakpoint
ALTER TABLE "document_template" DROP CONSTRAINT "document_template_type";--> statement-breakpoint
ALTER TABLE "lease_offer" DROP CONSTRAINT "lease_offer_status";--> statement-breakpoint
ALTER TABLE "contract_type" ADD COLUMN "contract_template_id" bigint;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_company_code_id_company_code_id_fk" FOREIGN KEY ("company_code_id") REFERENCES "public"."company_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_request" ADD CONSTRAINT "approval_request_offer_revision_id_lease_offer_revision_id_fk" FOREIGN KEY ("offer_revision_id") REFERENCES "public"."lease_offer_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_request_step" ADD CONSTRAINT "approval_request_step_request_id_approval_request_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."approval_request"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_request_step" ADD CONSTRAINT "approval_request_step_role_id_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."role"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_request_step" ADD CONSTRAINT "approval_request_step_decided_by_app_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_step" ADD CONSTRAINT "approval_step_company_code_id_company_code_id_fk" FOREIGN KEY ("company_code_id") REFERENCES "public"."company_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_step" ADD CONSTRAINT "approval_step_role_id_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."role"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_company_code_id_company_code_id_fk" FOREIGN KEY ("company_code_id") REFERENCES "public"."company_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_contract_id_lease_contract_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."lease_contract"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_uploaded_by_app_user_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issued_document" ADD CONSTRAINT "issued_document_offer_revision_id_lease_offer_revision_id_fk" FOREIGN KEY ("offer_revision_id") REFERENCES "public"."lease_offer_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issued_document" ADD CONSTRAINT "issued_document_contract_version_id_lease_contract_version_id_fk" FOREIGN KEY ("contract_version_id") REFERENCES "public"."lease_contract_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lease_contract" ADD CONSTRAINT "lease_contract_company_code_id_company_code_id_fk" FOREIGN KEY ("company_code_id") REFERENCES "public"."company_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lease_contract" ADD CONSTRAINT "lease_contract_partner_id_business_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."business_partner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lease_contract" ADD CONSTRAINT "lease_contract_contract_type_id_contract_type_id_fk" FOREIGN KEY ("contract_type_id") REFERENCES "public"."contract_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lease_contract" ADD CONSTRAINT "lease_contract_offer_id_lease_offer_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."lease_offer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lease_contract_version" ADD CONSTRAINT "lease_contract_version_contract_id_lease_contract_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."lease_contract"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lease_contract_version" ADD CONSTRAINT "lease_contract_version_term_set_id_term_set_id_fk" FOREIGN KEY ("term_set_id") REFERENCES "public"."term_set"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lease_contract_version" ADD CONSTRAINT "lease_contract_version_activated_by_app_user_id_fk" FOREIGN KEY ("activated_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_allocation" ADD CONSTRAINT "space_allocation_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_allocation" ADD CONSTRAINT "space_allocation_offer_id_lease_offer_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."lease_offer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_allocation" ADD CONSTRAINT "space_allocation_contract_id_lease_contract_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."lease_contract"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approval_request_open_idx" ON "approval_request" USING btree ("company_code_id") WHERE "approval_request"."status" = 'open';--> statement-breakpoint
CREATE INDEX "document_contract_idx" ON "document" USING btree ("contract_id");--> statement-breakpoint
CREATE INDEX "lease_contract_partner_idx" ON "lease_contract" USING btree ("partner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lease_contract_version_current_key" ON "lease_contract_version" USING btree ("contract_id") WHERE "lease_contract_version"."is_current";--> statement-breakpoint
CREATE INDEX "space_allocation_offer_idx" ON "space_allocation" USING btree ("offer_id");--> statement-breakpoint
CREATE INDEX "space_allocation_contract_idx" ON "space_allocation" USING btree ("contract_id");--> statement-breakpoint
ALTER TABLE "contract_type" ADD CONSTRAINT "contract_type_contract_template_id_document_template_id_fk" FOREIGN KEY ("contract_template_id") REFERENCES "public"."document_template"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_template" ADD CONSTRAINT "document_template_type" CHECK ("document_template"."document_type" in ('offer_letter', 'contract'));--> statement-breakpoint
ALTER TABLE "lease_offer" ADD CONSTRAINT "lease_offer_status" CHECK ("lease_offer"."status" in ('draft', 'submitted', 'returned', 'rejected', 'approved', 'accepted', 'converted', 'expired', 'withdrawn'));