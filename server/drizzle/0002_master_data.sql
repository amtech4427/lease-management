CREATE TABLE "chart_of_accounts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "chart_of_accounts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" varchar(10) NOT NULL,
	"name" varchar(120) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "chart_of_accounts_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "saved_view" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "saved_view_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" bigint NOT NULL,
	"resource" varchar(40) NOT NULL,
	"name" varchar(80) NOT NULL,
	"settings" jsonb NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	CONSTRAINT "saved_view_name_key" UNIQUE("user_id","resource","name")
);
--> statement-breakpoint
CREATE TABLE "cost_center" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cost_center_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"company_code_id" bigint NOT NULL,
	"code" varchar(20) NOT NULL,
	"name" varchar(120) NOT NULL,
	"profit_center_id" bigint,
	"is_blocked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "cost_center_code_key" UNIQUE("company_code_id","code"),
	CONSTRAINT "cost_center_company_key" UNIQUE("company_code_id","id")
);
--> statement-breakpoint
CREATE TABLE "gl_account" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "gl_account_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"chart_of_accounts_id" bigint NOT NULL,
	"code" varchar(20) NOT NULL,
	"name" varchar(120) NOT NULL,
	"account_type" varchar(20) NOT NULL,
	"is_blocked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "gl_account_code_key" UNIQUE("chart_of_accounts_id","code"),
	CONSTRAINT "gl_account_type" CHECK ("gl_account"."account_type" in ('asset', 'liability', 'equity', 'income', 'expense'))
);
--> statement-breakpoint
CREATE TABLE "payment_term" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payment_term_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" varchar(10) NOT NULL,
	"name" varchar(120) NOT NULL,
	"net_days" integer DEFAULT 0 NOT NULL,
	"is_blocked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "payment_term_code_unique" UNIQUE("code"),
	CONSTRAINT "payment_term_days" CHECK ("payment_term"."net_days" between 0 and 365)
);
--> statement-breakpoint
CREATE TABLE "profit_center" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "profit_center_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"company_code_id" bigint NOT NULL,
	"code" varchar(20) NOT NULL,
	"name" varchar(120) NOT NULL,
	"is_blocked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "profit_center_code_key" UNIQUE("company_code_id","code"),
	CONSTRAINT "profit_center_company_key" UNIQUE("company_code_id","id")
);
--> statement-breakpoint
CREATE TABLE "tax_code" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "tax_code_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" varchar(10) NOT NULL,
	"name" varchar(120) NOT NULL,
	"country_code" char(2) NOT NULL,
	"kind" varchar(20) NOT NULL,
	"is_blocked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "tax_code_code_unique" UNIQUE("code"),
	CONSTRAINT "tax_code_kind" CHECK ("tax_code"."kind" in ('output', 'withholding'))
);
--> statement-breakpoint
CREATE TABLE "tax_rate" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "tax_rate_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"tax_code_id" bigint NOT NULL,
	"rate" numeric(7, 4) NOT NULL,
	"valid_from" date NOT NULL,
	"valid_to" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "tax_rate_range" CHECK ("tax_rate"."rate" between 0 and 100),
	CONSTRAINT "tax_rate_period" CHECK ("tax_rate"."valid_to" is null or "tax_rate"."valid_to" >= "tax_rate"."valid_from")
);
--> statement-breakpoint
CREATE TABLE "business_partner" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "business_partner_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" varchar(20) NOT NULL,
	"partner_type" varchar(20) NOT NULL,
	"name" varchar(160) NOT NULL,
	"contact_person" varchar(120),
	"email" varchar(254),
	"phone" varchar(40),
	"is_blocked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "business_partner_code_unique" UNIQUE("code"),
	CONSTRAINT "business_partner_type" CHECK ("business_partner"."partner_type" in ('organization', 'person'))
);
--> statement-breakpoint
CREATE TABLE "partner_address" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "partner_address_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"partner_id" bigint NOT NULL,
	"address_type" varchar(20) NOT NULL,
	"address_line" varchar(200) NOT NULL,
	"city" varchar(80),
	"region" varchar(80),
	"postal_code" varchar(20),
	"country_code" char(2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "partner_address_type_key" UNIQUE("partner_id","address_type"),
	CONSTRAINT "partner_address_type" CHECK ("partner_address"."address_type" in ('registered', 'billing', 'mailing'))
);
--> statement-breakpoint
CREATE TABLE "partner_company" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "partner_company_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"partner_id" bigint NOT NULL,
	"company_code_id" bigint NOT NULL,
	"erp_customer_no" varchar(40),
	"receivable_account_id" bigint,
	"payment_term_id" bigint,
	"output_tax_code_id" bigint,
	"withholding_tax_code_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "partner_company_key" UNIQUE("partner_id","company_code_id")
);
--> statement-breakpoint
CREATE TABLE "partner_tax_number" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "partner_tax_number_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"partner_id" bigint NOT NULL,
	"country_code" char(2) NOT NULL,
	"tax_number_type" varchar(20) NOT NULL,
	"tax_number" varchar(40) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "partner_tax_number_key" UNIQUE("partner_id","country_code","tax_number_type")
);
--> statement-breakpoint
CREATE TABLE "space_rate" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "space_rate_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"space_id" bigint NOT NULL,
	"basis" varchar(20) NOT NULL,
	"amount" numeric(19, 4) NOT NULL,
	"valid_from" date NOT NULL,
	"valid_to" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "space_rate_basis" CHECK ("space_rate"."basis" in ('per_area', 'fixed')),
	CONSTRAINT "space_rate_amount" CHECK ("space_rate"."amount" >= 0),
	CONSTRAINT "space_rate_period" CHECK ("space_rate"."valid_to" is null or "space_rate"."valid_to" >= "space_rate"."valid_from")
);
--> statement-breakpoint
ALTER TABLE "number_range" DROP CONSTRAINT "number_range_key";--> statement-breakpoint
ALTER TABLE "number_range" ALTER COLUMN "company_code_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "company_code" ADD COLUMN "chart_of_accounts_id" bigint;--> statement-breakpoint
ALTER TABLE "company_code" ADD COLUMN "tax_number" varchar(40);--> statement-breakpoint
ALTER TABLE "company_code" ADD COLUMN "address_line" varchar(200);--> statement-breakpoint
ALTER TABLE "company_code" ADD COLUMN "city" varchar(80);--> statement-breakpoint
ALTER TABLE "company_code" ADD COLUMN "region" varchar(80);--> statement-breakpoint
ALTER TABLE "company_code" ADD COLUMN "postal_code" varchar(20);--> statement-breakpoint
ALTER TABLE "app_user" ADD COLUMN "must_change_password" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "change_log" ADD COLUMN "parent_type" varchar(40);--> statement-breakpoint
ALTER TABLE "change_log" ADD COLUMN "parent_id" bigint;--> statement-breakpoint
ALTER TABLE "building" ADD COLUMN "cost_center_id" bigint;--> statement-breakpoint
ALTER TABLE "building" ADD COLUMN "profit_center_id" bigint;--> statement-breakpoint
ALTER TABLE "measurement_type" ADD COLUMN "is_leasable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "measurement_type" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "measurement_type" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "measurement_type" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "space_measurement" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "space_measurement" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "space_measurement" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "space_type" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "space_type" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "space_type" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "saved_view" ADD CONSTRAINT "saved_view_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_center" ADD CONSTRAINT "cost_center_company_code_id_company_code_id_fk" FOREIGN KEY ("company_code_id") REFERENCES "public"."company_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_center" ADD CONSTRAINT "cost_center_profit_center_fk" FOREIGN KEY ("company_code_id","profit_center_id") REFERENCES "public"."profit_center"("company_code_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gl_account" ADD CONSTRAINT "gl_account_chart_of_accounts_id_chart_of_accounts_id_fk" FOREIGN KEY ("chart_of_accounts_id") REFERENCES "public"."chart_of_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profit_center" ADD CONSTRAINT "profit_center_company_code_id_company_code_id_fk" FOREIGN KEY ("company_code_id") REFERENCES "public"."company_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_code" ADD CONSTRAINT "tax_code_country_code_country_code_fk" FOREIGN KEY ("country_code") REFERENCES "public"."country"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_rate" ADD CONSTRAINT "tax_rate_tax_code_id_tax_code_id_fk" FOREIGN KEY ("tax_code_id") REFERENCES "public"."tax_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_address" ADD CONSTRAINT "partner_address_partner_id_business_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."business_partner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_address" ADD CONSTRAINT "partner_address_country_code_country_code_fk" FOREIGN KEY ("country_code") REFERENCES "public"."country"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_company" ADD CONSTRAINT "partner_company_partner_id_business_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."business_partner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_company" ADD CONSTRAINT "partner_company_company_code_id_company_code_id_fk" FOREIGN KEY ("company_code_id") REFERENCES "public"."company_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_company" ADD CONSTRAINT "partner_company_receivable_account_id_gl_account_id_fk" FOREIGN KEY ("receivable_account_id") REFERENCES "public"."gl_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_company" ADD CONSTRAINT "partner_company_payment_term_id_payment_term_id_fk" FOREIGN KEY ("payment_term_id") REFERENCES "public"."payment_term"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_company" ADD CONSTRAINT "partner_company_output_tax_code_id_tax_code_id_fk" FOREIGN KEY ("output_tax_code_id") REFERENCES "public"."tax_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_company" ADD CONSTRAINT "partner_company_withholding_tax_code_id_tax_code_id_fk" FOREIGN KEY ("withholding_tax_code_id") REFERENCES "public"."tax_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_tax_number" ADD CONSTRAINT "partner_tax_number_partner_id_business_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."business_partner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_tax_number" ADD CONSTRAINT "partner_tax_number_country_code_country_code_fk" FOREIGN KEY ("country_code") REFERENCES "public"."country"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_rate" ADD CONSTRAINT "space_rate_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "saved_view_default_key" ON "saved_view" USING btree ("user_id","resource") WHERE "saved_view"."is_default";--> statement-breakpoint
ALTER TABLE "company_code" ADD CONSTRAINT "company_code_chart_of_accounts_id_chart_of_accounts_id_fk" FOREIGN KEY ("chart_of_accounts_id") REFERENCES "public"."chart_of_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "building" ADD CONSTRAINT "building_cost_center_fk" FOREIGN KEY ("company_code_id","cost_center_id") REFERENCES "public"."cost_center"("company_code_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "building" ADD CONSTRAINT "building_profit_center_fk" FOREIGN KEY ("company_code_id","profit_center_id") REFERENCES "public"."profit_center"("company_code_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "change_log_parent_idx" ON "change_log" USING btree ("parent_type","parent_id","changed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "measurement_type_leasable_key" ON "measurement_type" USING btree ("is_leasable") WHERE "measurement_type"."is_leasable";--> statement-breakpoint
ALTER TABLE "number_range" ADD CONSTRAINT "number_range_key" UNIQUE NULLS NOT DISTINCT("company_code_id","object_type");