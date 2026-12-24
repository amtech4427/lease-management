CREATE TABLE "cash_flow_item" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cash_flow_item_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"term_set_id" bigint NOT NULL,
	"condition_id" bigint NOT NULL,
	"line_no" integer NOT NULL,
	"item_kind" varchar(16) NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"billing_date" date NOT NULL,
	"due_date" date NOT NULL,
	"net" numeric(19, 4) NOT NULL,
	"tax" numeric(19, 4) NOT NULL,
	"withholding" numeric(19, 4) NOT NULL,
	"status" varchar(10) DEFAULT 'planned' NOT NULL,
	CONSTRAINT "cash_flow_item_line_key" UNIQUE("term_set_id","line_no"),
	CONSTRAINT "cash_flow_item_kind" CHECK ("cash_flow_item"."item_kind" in ('billing', 'advance_applied')),
	CONSTRAINT "cash_flow_item_status" CHECK ("cash_flow_item"."status" in ('planned', 'posted', 'reversed')),
	CONSTRAINT "cash_flow_item_period" CHECK ("cash_flow_item"."period_to" >= "cash_flow_item"."period_from")
);
--> statement-breakpoint
CREATE TABLE "condition_type" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "condition_type_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" varchar(20) NOT NULL,
	"name" varchar(120) NOT NULL,
	"kind" varchar(10) NOT NULL,
	"is_taxable" boolean DEFAULT false NOT NULL,
	"is_blocked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "condition_type_code_unique" UNIQUE("code"),
	CONSTRAINT "condition_type_kind" CHECK ("condition_type"."kind" in ('rent', 'charge', 'deposit', 'advance'))
);
--> statement-breakpoint
CREATE TABLE "contract_type" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "contract_type_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" varchar(20) NOT NULL,
	"name" varchar(120) NOT NULL,
	"direction" varchar(3) DEFAULT 'out' NOT NULL,
	"proration" varchar(10) NOT NULL,
	"offer_template_id" bigint,
	"is_blocked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "contract_type_code_unique" UNIQUE("code"),
	CONSTRAINT "contract_type_direction" CHECK ("contract_type"."direction" in ('out', 'in')),
	CONSTRAINT "contract_type_proration" CHECK ("contract_type"."proration" in ('actual', '30_360'))
);
--> statement-breakpoint
CREATE TABLE "document_template" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "document_template_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" varchar(20) NOT NULL,
	"name" varchar(120) NOT NULL,
	"document_type" varchar(20) NOT NULL,
	"body" text NOT NULL,
	"is_blocked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "document_template_code_unique" UNIQUE("code"),
	CONSTRAINT "document_template_type" CHECK ("document_template"."document_type" in ('offer_letter'))
);
--> statement-breakpoint
CREATE TABLE "lease_offer" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "lease_offer_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"company_code_id" bigint NOT NULL,
	"code" varchar(20) NOT NULL,
	"partner_id" bigint NOT NULL,
	"contract_type_id" bigint NOT NULL,
	"status" varchar(12) DEFAULT 'draft' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "lease_offer_code_key" UNIQUE("company_code_id","code"),
	CONSTRAINT "lease_offer_status" CHECK ("lease_offer"."status" in ('draft', 'submitted', 'withdrawn'))
);
--> statement-breakpoint
CREATE TABLE "lease_offer_revision" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "lease_offer_revision_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"offer_id" bigint NOT NULL,
	"revision_no" smallint NOT NULL,
	"is_current" boolean DEFAULT true NOT NULL,
	"term_set_id" bigint NOT NULL,
	"valid_until" date NOT NULL,
	"notes" varchar(2000),
	"total_rent" numeric(19, 4) DEFAULT '0' NOT NULL,
	"submitted_at" timestamp with time zone,
	"submitted_by" bigint,
	CONSTRAINT "lease_offer_revision_term_set_id_unique" UNIQUE("term_set_id"),
	CONSTRAINT "lease_offer_revision_key" UNIQUE("offer_id","revision_no")
);
--> statement-breakpoint
CREATE TABLE "term_condition" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "term_condition_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"term_set_id" bigint NOT NULL,
	"line_no" smallint NOT NULL,
	"condition_type_id" bigint NOT NULL,
	"space_id" bigint,
	"calculation" varchar(12) NOT NULL,
	"amount" numeric(19, 4) NOT NULL,
	"frequency" varchar(12) NOT NULL,
	"timing" varchar(8) NOT NULL,
	"billing_day" smallint,
	"valid_from" date,
	"valid_to" date,
	"free_months" smallint DEFAULT 0 NOT NULL,
	"escalation_kind" varchar(8),
	"escalation_value" numeric(19, 4),
	"escalation_every_months" smallint,
	"escalation_compounds" boolean DEFAULT false NOT NULL,
	"apply_to" varchar(5),
	"apply_months" smallint,
	"output_tax_code_id" bigint,
	"withholding_tax_code_id" bigint,
	CONSTRAINT "term_condition_line_key" UNIQUE("term_set_id","line_no"),
	CONSTRAINT "term_condition_calculation" CHECK ("term_condition"."calculation" in ('fixed', 'per_area', 'rent_months')),
	CONSTRAINT "term_condition_amount" CHECK ("term_condition"."amount" > 0),
	CONSTRAINT "term_condition_frequency" CHECK ("term_condition"."frequency" in ('one_time', 'monthly', 'quarterly', 'semiannual', 'annual')),
	CONSTRAINT "term_condition_timing" CHECK ("term_condition"."timing" in ('advance', 'arrears')),
	CONSTRAINT "term_condition_billing_day" CHECK ("term_condition"."billing_day" between 1 and 31),
	CONSTRAINT "term_condition_period" CHECK ("term_condition"."valid_to" >= "term_condition"."valid_from"),
	CONSTRAINT "term_condition_free" CHECK ("term_condition"."free_months" >= 0),
	CONSTRAINT "term_condition_escalation" CHECK (("term_condition"."escalation_kind" is null and "term_condition"."escalation_value" is null and "term_condition"."escalation_every_months" is null)
      or ("term_condition"."escalation_kind" in ('percent', 'amount') and "term_condition"."escalation_value" > 0 and "term_condition"."escalation_every_months" > 0)),
	CONSTRAINT "term_condition_apply" CHECK (("term_condition"."apply_to" is null and "term_condition"."apply_months" is null) or ("term_condition"."apply_to" in ('first', 'last') and "term_condition"."apply_months" > 0))
);
--> statement-breakpoint
CREATE TABLE "term_set" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "term_set_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"payment_term_id" bigint,
	"proration" varchar(10) NOT NULL,
	"currency_code" char(3) NOT NULL,
	CONSTRAINT "term_set_period" CHECK ("term_set"."end_date" >= "term_set"."start_date"),
	CONSTRAINT "term_set_proration" CHECK ("term_set"."proration" in ('actual', '30_360'))
);
--> statement-breakpoint
CREATE TABLE "term_space" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "term_space_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"term_set_id" bigint NOT NULL,
	"space_id" bigint NOT NULL,
	"area" numeric(14, 4),
	CONSTRAINT "term_space_key" UNIQUE("term_set_id","space_id"),
	CONSTRAINT "term_space_area" CHECK ("term_space"."area" > 0)
);
--> statement-breakpoint
ALTER TABLE "cash_flow_item" ADD CONSTRAINT "cash_flow_item_term_set_id_term_set_id_fk" FOREIGN KEY ("term_set_id") REFERENCES "public"."term_set"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_flow_item" ADD CONSTRAINT "cash_flow_item_condition_id_term_condition_id_fk" FOREIGN KEY ("condition_id") REFERENCES "public"."term_condition"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_type" ADD CONSTRAINT "contract_type_offer_template_id_document_template_id_fk" FOREIGN KEY ("offer_template_id") REFERENCES "public"."document_template"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lease_offer" ADD CONSTRAINT "lease_offer_company_code_id_company_code_id_fk" FOREIGN KEY ("company_code_id") REFERENCES "public"."company_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lease_offer" ADD CONSTRAINT "lease_offer_partner_id_business_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."business_partner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lease_offer" ADD CONSTRAINT "lease_offer_contract_type_id_contract_type_id_fk" FOREIGN KEY ("contract_type_id") REFERENCES "public"."contract_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lease_offer_revision" ADD CONSTRAINT "lease_offer_revision_offer_id_lease_offer_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."lease_offer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lease_offer_revision" ADD CONSTRAINT "lease_offer_revision_term_set_id_term_set_id_fk" FOREIGN KEY ("term_set_id") REFERENCES "public"."term_set"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lease_offer_revision" ADD CONSTRAINT "lease_offer_revision_submitted_by_app_user_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_condition" ADD CONSTRAINT "term_condition_term_set_id_term_set_id_fk" FOREIGN KEY ("term_set_id") REFERENCES "public"."term_set"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_condition" ADD CONSTRAINT "term_condition_condition_type_id_condition_type_id_fk" FOREIGN KEY ("condition_type_id") REFERENCES "public"."condition_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_condition" ADD CONSTRAINT "term_condition_output_tax_code_id_tax_code_id_fk" FOREIGN KEY ("output_tax_code_id") REFERENCES "public"."tax_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_condition" ADD CONSTRAINT "term_condition_withholding_tax_code_id_tax_code_id_fk" FOREIGN KEY ("withholding_tax_code_id") REFERENCES "public"."tax_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_condition" ADD CONSTRAINT "term_condition_space_fk" FOREIGN KEY ("term_set_id","space_id") REFERENCES "public"."term_space"("term_set_id","space_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_set" ADD CONSTRAINT "term_set_payment_term_id_payment_term_id_fk" FOREIGN KEY ("payment_term_id") REFERENCES "public"."payment_term"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_set" ADD CONSTRAINT "term_set_currency_code_currency_code_fk" FOREIGN KEY ("currency_code") REFERENCES "public"."currency"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_space" ADD CONSTRAINT "term_space_term_set_id_term_set_id_fk" FOREIGN KEY ("term_set_id") REFERENCES "public"."term_set"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "term_space" ADD CONSTRAINT "term_space_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cash_flow_item_condition_idx" ON "cash_flow_item" USING btree ("condition_id");--> statement-breakpoint
CREATE INDEX "lease_offer_partner_idx" ON "lease_offer" USING btree ("partner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lease_offer_revision_current_key" ON "lease_offer_revision" USING btree ("offer_id") WHERE "lease_offer_revision"."is_current";--> statement-breakpoint
CREATE INDEX "term_space_space_idx" ON "term_space" USING btree ("space_id");