CREATE TABLE "master_extension" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "master_extension_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"company_code_id" bigint NOT NULL,
	"gl_account_id" bigint,
	"tax_code_id" bigint,
	"payment_term_id" bigint,
	"contract_type_id" bigint,
	"condition_type_id" bigint,
	"space_type_id" bigint,
	"measurement_type_id" bigint,
	"permit_type_id" bigint,
	"document_type_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "master_extension_key" UNIQUE NULLS NOT DISTINCT("gl_account_id","tax_code_id","payment_term_id","contract_type_id","condition_type_id","space_type_id","measurement_type_id","permit_type_id","document_type_id","company_code_id"),
	CONSTRAINT "master_extension_one" CHECK (num_nonnulls("master_extension"."gl_account_id", "master_extension"."tax_code_id", "master_extension"."payment_term_id", "master_extension"."contract_type_id", "master_extension"."condition_type_id", "master_extension"."space_type_id", "master_extension"."measurement_type_id", "master_extension"."permit_type_id", "master_extension"."document_type_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "api_client" ADD COLUMN "extends_new" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "partner_company" ADD COLUMN "is_blocked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "master_extension" ADD CONSTRAINT "master_extension_company_code_id_company_code_id_fk" FOREIGN KEY ("company_code_id") REFERENCES "public"."company_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "master_extension" ADD CONSTRAINT "master_extension_gl_account_id_gl_account_id_fk" FOREIGN KEY ("gl_account_id") REFERENCES "public"."gl_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "master_extension" ADD CONSTRAINT "master_extension_tax_code_id_tax_code_id_fk" FOREIGN KEY ("tax_code_id") REFERENCES "public"."tax_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "master_extension" ADD CONSTRAINT "master_extension_payment_term_id_payment_term_id_fk" FOREIGN KEY ("payment_term_id") REFERENCES "public"."payment_term"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "master_extension" ADD CONSTRAINT "master_extension_contract_type_id_contract_type_id_fk" FOREIGN KEY ("contract_type_id") REFERENCES "public"."contract_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "master_extension" ADD CONSTRAINT "master_extension_condition_type_id_condition_type_id_fk" FOREIGN KEY ("condition_type_id") REFERENCES "public"."condition_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "master_extension" ADD CONSTRAINT "master_extension_space_type_id_space_type_id_fk" FOREIGN KEY ("space_type_id") REFERENCES "public"."space_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "master_extension" ADD CONSTRAINT "master_extension_measurement_type_id_measurement_type_id_fk" FOREIGN KEY ("measurement_type_id") REFERENCES "public"."measurement_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "master_extension" ADD CONSTRAINT "master_extension_permit_type_id_permit_type_id_fk" FOREIGN KEY ("permit_type_id") REFERENCES "public"."permit_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "master_extension" ADD CONSTRAINT "master_extension_document_type_id_document_type_id_fk" FOREIGN KEY ("document_type_id") REFERENCES "public"."document_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "master_extension_gl_account_idx" ON "master_extension" USING btree ("gl_account_id");--> statement-breakpoint
CREATE INDEX "master_extension_tax_code_idx" ON "master_extension" USING btree ("tax_code_id");--> statement-breakpoint
CREATE INDEX "master_extension_payment_term_idx" ON "master_extension" USING btree ("payment_term_id");--> statement-breakpoint
CREATE INDEX "master_extension_contract_type_idx" ON "master_extension" USING btree ("contract_type_id");--> statement-breakpoint
CREATE INDEX "master_extension_condition_type_idx" ON "master_extension" USING btree ("condition_type_id");--> statement-breakpoint
CREATE INDEX "master_extension_space_type_idx" ON "master_extension" USING btree ("space_type_id");--> statement-breakpoint
CREATE INDEX "master_extension_measurement_type_idx" ON "master_extension" USING btree ("measurement_type_id");--> statement-breakpoint
CREATE INDEX "master_extension_permit_type_idx" ON "master_extension" USING btree ("permit_type_id");--> statement-breakpoint
CREATE INDEX "master_extension_document_type_idx" ON "master_extension" USING btree ("document_type_id");--> statement-breakpoint
-- Everything shared so far stays usable everywhere. GL accounts go to the company codes that use their chart.
INSERT INTO master_extension (company_code_id, gl_account_id) SELECT c.id, a.id FROM company_code c JOIN gl_account a ON a.chart_of_accounts_id = c.chart_of_accounts_id;--> statement-breakpoint
INSERT INTO master_extension (company_code_id, tax_code_id) SELECT c.id, x.id FROM company_code c, tax_code x;--> statement-breakpoint
INSERT INTO master_extension (company_code_id, payment_term_id) SELECT c.id, x.id FROM company_code c, payment_term x;--> statement-breakpoint
INSERT INTO master_extension (company_code_id, contract_type_id) SELECT c.id, x.id FROM company_code c, contract_type x;--> statement-breakpoint
INSERT INTO master_extension (company_code_id, condition_type_id) SELECT c.id, x.id FROM company_code c, condition_type x;--> statement-breakpoint
INSERT INTO master_extension (company_code_id, space_type_id) SELECT c.id, x.id FROM company_code c, space_type x;--> statement-breakpoint
INSERT INTO master_extension (company_code_id, measurement_type_id) SELECT c.id, x.id FROM company_code c, measurement_type x;--> statement-breakpoint
INSERT INTO master_extension (company_code_id, permit_type_id) SELECT c.id, x.id FROM company_code c, permit_type x;--> statement-breakpoint
INSERT INTO master_extension (company_code_id, document_type_id) SELECT c.id, x.id FROM company_code c, document_type x;--> statement-breakpoint
-- Partners belong to the company codes that have settings, offers or contracts of them; with only one company code, all do.
INSERT INTO partner_company (partner_id, company_code_id)
  SELECT partner_id, company_code_id FROM lease_offer
  UNION SELECT partner_id, company_code_id FROM lease_contract
  UNION SELECT p.id, c.id FROM business_partner p, company_code c WHERE (SELECT count(*) FROM company_code) = 1
ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE api_client SET extends_new = true;--> statement-breakpoint
INSERT INTO role_permission (role_id, permission) SELECT role_id, 'partner.create' FROM role_permission WHERE permission = 'partner.write' ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO role_permission (role_id, permission) SELECT id, p FROM role, unnest(array['client.manage', 'partner.delete']) p WHERE code = 'ADMIN' ON CONFLICT DO NOTHING;--> statement-breakpoint
-- Shared records are kept by client administrators from now on. A program that did so goes on, unless a person holds the same role.
INSERT INTO role_permission (role_id, permission) SELECT DISTINCT c.role_id, 'client.manage' FROM api_client c
  JOIN role_permission p ON p.role_id = c.role_id AND p.permission = 'finance.write'
  JOIN role_authorization a ON a.role_id = c.role_id AND a.object = 'company_code' AND a.company_code_id IS NULL
  WHERE c.company_code_id IS NULL AND NOT EXISTS (SELECT 1 FROM user_role u WHERE u.role_id = c.role_id) ON CONFLICT DO NOTHING;
