CREATE TABLE "api_client" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "api_client_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" varchar(120) NOT NULL,
	"role_id" bigint NOT NULL,
	"company_code_id" bigint,
	"is_blocked" boolean DEFAULT false NOT NULL,
	"token_hash" varchar(64),
	"token_created_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "api_client_name_unique" UNIQUE("name"),
	CONSTRAINT "api_client_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "account_determination" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "account_determination_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"chart_of_accounts_id" bigint NOT NULL,
	"account_key" varchar(12) NOT NULL,
	"condition_type_id" bigint,
	"space_type_id" bigint,
	"tax_code_id" bigint,
	"gl_account_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "account_determination_key" UNIQUE NULLS NOT DISTINCT("chart_of_accounts_id","account_key","condition_type_id","space_type_id","tax_code_id"),
	CONSTRAINT "account_determination_subject" CHECK (("account_determination"."account_key" = 'receivable' and num_nonnulls("account_determination"."condition_type_id", "account_determination"."space_type_id", "account_determination"."tax_code_id") = 0)
      or ("account_determination"."account_key" = 'condition' and "account_determination"."condition_type_id" is not null and "account_determination"."tax_code_id" is null)
      or ("account_determination"."account_key" = 'output_tax' and "account_determination"."tax_code_id" is not null and num_nonnulls("account_determination"."condition_type_id", "account_determination"."space_type_id") = 0))
);
--> statement-breakpoint
CREATE TABLE "export_batch" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "export_batch_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"company_code_id" bigint NOT NULL,
	"code" varchar(20) NOT NULL,
	"status" varchar(10) DEFAULT 'sent' NOT NULL,
	"currency_code" char(3) NOT NULL,
	"entry_count" integer NOT NULL,
	"total_amount" numeric(19, 4) NOT NULL,
	"content" json NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint,
	CONSTRAINT "export_batch_code_key" UNIQUE("company_code_id","code"),
	CONSTRAINT "export_batch_status" CHECK ("export_batch"."status" in ('sent', 'accepted', 'rejected', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "journal_entry" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "journal_entry_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"company_code_id" bigint NOT NULL,
	"code" varchar(20) NOT NULL,
	"run_id" bigint,
	"reverses_id" bigint,
	"contract_id" bigint NOT NULL,
	"partner_id" bigint NOT NULL,
	"document_date" date NOT NULL,
	"posting_date" date NOT NULL,
	"currency_code" char(3) NOT NULL,
	"total_amount" numeric(19, 4) NOT NULL,
	"reason" varchar(1000),
	"erp_status" varchar(10) DEFAULT 'open' NOT NULL,
	"export_batch_id" bigint,
	"erp_document_no" varchar(60),
	"erp_message" varchar(1000),
	"erp_answered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint,
	CONSTRAINT "journal_entry_reverses_id_unique" UNIQUE("reverses_id"),
	CONSTRAINT "journal_entry_code_key" UNIQUE("company_code_id","code"),
	CONSTRAINT "journal_entry_origin" CHECK (num_nonnulls("journal_entry"."run_id", "journal_entry"."reverses_id") = 1),
	CONSTRAINT "journal_entry_erp_status" CHECK ("journal_entry"."erp_status" in ('open', 'sent', 'accepted', 'rejected', 'not_needed')),
	CONSTRAINT "journal_entry_exported" CHECK ("journal_entry"."erp_status" not in ('sent', 'accepted', 'rejected') or "journal_entry"."export_batch_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "journal_line" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "journal_line_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"entry_id" bigint NOT NULL,
	"line_no" smallint NOT NULL,
	"cash_flow_item_id" bigint NOT NULL,
	"line_kind" varchar(12) NOT NULL,
	"gl_account_id" bigint NOT NULL,
	"debit" numeric(19, 4) DEFAULT '0' NOT NULL,
	"credit" numeric(19, 4) DEFAULT '0' NOT NULL,
	"tax_code_id" bigint,
	"tax_base" numeric(19, 4),
	"cost_center_id" bigint,
	"profit_center_id" bigint,
	"due_date" date,
	"withholding_tax_code_id" bigint,
	"withholding" numeric(19, 4),
	"text" varchar(200) NOT NULL,
	CONSTRAINT "journal_line_key" UNIQUE("entry_id","line_no"),
	CONSTRAINT "journal_line_side" CHECK (("journal_line"."debit" > 0 and "journal_line"."credit" = 0) or ("journal_line"."credit" > 0 and "journal_line"."debit" = 0)),
	CONSTRAINT "journal_line_kind" CHECK ("journal_line"."line_kind" in ('receivable', 'condition', 'output_tax'))
);
--> statement-breakpoint
CREATE TABLE "posting_run" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "posting_run_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"company_code_id" bigint NOT NULL,
	"code" varchar(20) NOT NULL,
	"billed_from" date NOT NULL,
	"billed_to" date NOT NULL,
	"posting_date" date,
	"currency_code" char(3) NOT NULL,
	"entry_count" integer NOT NULL,
	"total_amount" numeric(19, 4) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint,
	CONSTRAINT "posting_run_code_key" UNIQUE("company_code_id","code"),
	CONSTRAINT "posting_run_period" CHECK ("posting_run"."billed_to" >= "posting_run"."billed_from")
);
--> statement-breakpoint
ALTER TABLE "cash_flow_item" DROP CONSTRAINT "cash_flow_item_status";--> statement-breakpoint
ALTER TABLE "document_template" DROP CONSTRAINT "document_template_type";--> statement-breakpoint
ALTER TABLE "issued_document" DROP CONSTRAINT "issued_document_subject";--> statement-breakpoint
ALTER TABLE "company_code" ADD COLUMN "erp_code" varchar(40);--> statement-breakpoint
ALTER TABLE "company_code" ADD COLUMN "erp_same_codes" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "change_log" ADD COLUMN "api_client_id" bigint;--> statement-breakpoint
ALTER TABLE "cost_center" ADD COLUMN "erp_code" varchar(40);--> statement-breakpoint
ALTER TABLE "gl_account" ADD COLUMN "erp_code" varchar(40);--> statement-breakpoint
ALTER TABLE "profit_center" ADD COLUMN "erp_code" varchar(40);--> statement-breakpoint
ALTER TABLE "tax_code" ADD COLUMN "erp_code" varchar(40);--> statement-breakpoint
ALTER TABLE "cash_flow_item" ADD COLUMN "journal_entry_id" bigint;--> statement-breakpoint
ALTER TABLE "contract_type" ADD COLUMN "billing_template_id" bigint;--> statement-breakpoint
ALTER TABLE "issued_document" ADD COLUMN "journal_entry_id" bigint;--> statement-breakpoint
ALTER TABLE "api_client" ADD CONSTRAINT "api_client_role_id_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."role"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_client" ADD CONSTRAINT "api_client_company_code_id_company_code_id_fk" FOREIGN KEY ("company_code_id") REFERENCES "public"."company_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_determination" ADD CONSTRAINT "account_determination_chart_of_accounts_id_chart_of_accounts_id_fk" FOREIGN KEY ("chart_of_accounts_id") REFERENCES "public"."chart_of_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_determination" ADD CONSTRAINT "account_determination_condition_type_id_condition_type_id_fk" FOREIGN KEY ("condition_type_id") REFERENCES "public"."condition_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_determination" ADD CONSTRAINT "account_determination_space_type_id_space_type_id_fk" FOREIGN KEY ("space_type_id") REFERENCES "public"."space_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_determination" ADD CONSTRAINT "account_determination_tax_code_id_tax_code_id_fk" FOREIGN KEY ("tax_code_id") REFERENCES "public"."tax_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_determination" ADD CONSTRAINT "account_determination_gl_account_id_gl_account_id_fk" FOREIGN KEY ("gl_account_id") REFERENCES "public"."gl_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "export_batch" ADD CONSTRAINT "export_batch_company_code_id_company_code_id_fk" FOREIGN KEY ("company_code_id") REFERENCES "public"."company_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "export_batch" ADD CONSTRAINT "export_batch_currency_code_currency_code_fk" FOREIGN KEY ("currency_code") REFERENCES "public"."currency"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "export_batch" ADD CONSTRAINT "export_batch_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entry" ADD CONSTRAINT "journal_entry_company_code_id_company_code_id_fk" FOREIGN KEY ("company_code_id") REFERENCES "public"."company_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entry" ADD CONSTRAINT "journal_entry_run_id_posting_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."posting_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entry" ADD CONSTRAINT "journal_entry_reverses_id_journal_entry_id_fk" FOREIGN KEY ("reverses_id") REFERENCES "public"."journal_entry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entry" ADD CONSTRAINT "journal_entry_contract_id_lease_contract_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."lease_contract"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entry" ADD CONSTRAINT "journal_entry_partner_id_business_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."business_partner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entry" ADD CONSTRAINT "journal_entry_currency_code_currency_code_fk" FOREIGN KEY ("currency_code") REFERENCES "public"."currency"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entry" ADD CONSTRAINT "journal_entry_export_batch_id_export_batch_id_fk" FOREIGN KEY ("export_batch_id") REFERENCES "public"."export_batch"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entry" ADD CONSTRAINT "journal_entry_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_line" ADD CONSTRAINT "journal_line_entry_id_journal_entry_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_line" ADD CONSTRAINT "journal_line_cash_flow_item_id_cash_flow_item_id_fk" FOREIGN KEY ("cash_flow_item_id") REFERENCES "public"."cash_flow_item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_line" ADD CONSTRAINT "journal_line_gl_account_id_gl_account_id_fk" FOREIGN KEY ("gl_account_id") REFERENCES "public"."gl_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_line" ADD CONSTRAINT "journal_line_tax_code_id_tax_code_id_fk" FOREIGN KEY ("tax_code_id") REFERENCES "public"."tax_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_line" ADD CONSTRAINT "journal_line_cost_center_id_cost_center_id_fk" FOREIGN KEY ("cost_center_id") REFERENCES "public"."cost_center"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_line" ADD CONSTRAINT "journal_line_profit_center_id_profit_center_id_fk" FOREIGN KEY ("profit_center_id") REFERENCES "public"."profit_center"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_line" ADD CONSTRAINT "journal_line_withholding_tax_code_id_tax_code_id_fk" FOREIGN KEY ("withholding_tax_code_id") REFERENCES "public"."tax_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posting_run" ADD CONSTRAINT "posting_run_company_code_id_company_code_id_fk" FOREIGN KEY ("company_code_id") REFERENCES "public"."company_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posting_run" ADD CONSTRAINT "posting_run_currency_code_currency_code_fk" FOREIGN KEY ("currency_code") REFERENCES "public"."currency"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posting_run" ADD CONSTRAINT "posting_run_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "journal_entry_run_idx" ON "journal_entry" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "journal_entry_contract_idx" ON "journal_entry" USING btree ("contract_id");--> statement-breakpoint
CREATE INDEX "journal_entry_batch_idx" ON "journal_entry" USING btree ("export_batch_id");--> statement-breakpoint
CREATE INDEX "journal_entry_erp_idx" ON "journal_entry" USING btree ("company_code_id","erp_status");--> statement-breakpoint
CREATE INDEX "journal_line_item_idx" ON "journal_line" USING btree ("cash_flow_item_id");--> statement-breakpoint
CREATE INDEX "journal_line_account_idx" ON "journal_line" USING btree ("gl_account_id");--> statement-breakpoint
ALTER TABLE "change_log" ADD CONSTRAINT "change_log_api_client_id_api_client_id_fk" FOREIGN KEY ("api_client_id") REFERENCES "public"."api_client"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_flow_item" ADD CONSTRAINT "cash_flow_item_journal_entry_id_journal_entry_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_type" ADD CONSTRAINT "contract_type_billing_template_id_document_template_id_fk" FOREIGN KEY ("billing_template_id") REFERENCES "public"."document_template"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issued_document" ADD CONSTRAINT "issued_document_journal_entry_id_journal_entry_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cash_flow_item_journal_idx" ON "cash_flow_item" USING btree ("journal_entry_id");--> statement-breakpoint
CREATE INDEX "cash_flow_item_billing_idx" ON "cash_flow_item" USING btree ("billing_date") WHERE "cash_flow_item"."status" = 'planned' and "cash_flow_item"."replaced_by_id" is null;--> statement-breakpoint
ALTER TABLE "issued_document" ADD CONSTRAINT "issued_document_journal_entry_id_unique" UNIQUE("journal_entry_id");--> statement-breakpoint
ALTER TABLE "cash_flow_item" ADD CONSTRAINT "cash_flow_item_status" CHECK ("cash_flow_item"."status" in ('planned', 'posted') and ("cash_flow_item"."status" = 'posted') = ("cash_flow_item"."journal_entry_id" is not null));--> statement-breakpoint
ALTER TABLE "document_template" ADD CONSTRAINT "document_template_type" CHECK ("document_template"."document_type" in ('offer_letter', 'contract', 'amendment', 'renewal', 'termination', 'billing_statement'));--> statement-breakpoint
ALTER TABLE "issued_document" ADD CONSTRAINT "issued_document_subject" CHECK (num_nonnulls("issued_document"."offer_revision_id", "issued_document"."contract_version_id", "issued_document"."journal_entry_id") = 1);