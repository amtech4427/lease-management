CREATE TABLE "role_authorization" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "role_authorization_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"role_id" bigint NOT NULL,
	"object" varchar(40) NOT NULL,
	"company_code_id" bigint,
	"building_id" bigint,
	"space_id" bigint,
	"contract_type_id" bigint,
	"permit_type_id" bigint,
	CONSTRAINT "role_authorization_key" UNIQUE NULLS NOT DISTINCT("role_id","object","company_code_id","building_id","space_id","contract_type_id","permit_type_id"),
	CONSTRAINT "role_authorization_value" CHECK (num_nonnulls("role_authorization"."company_code_id", "role_authorization"."building_id", "role_authorization"."space_id", "role_authorization"."contract_type_id", "role_authorization"."permit_type_id") <= 1
      and ("role_authorization"."company_code_id" is null or "role_authorization"."object" = 'company_code') and ("role_authorization"."building_id" is null or "role_authorization"."object" = 'building') and ("role_authorization"."space_id" is null or "role_authorization"."object" = 'space')
      and ("role_authorization"."contract_type_id" is null or "role_authorization"."object" = 'contract_type') and ("role_authorization"."permit_type_id" is null or "role_authorization"."object" = 'permit_type'))
);
--> statement-breakpoint
ALTER TABLE "role" ADD COLUMN "description" varchar(500);--> statement-breakpoint
ALTER TABLE "role" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "role" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "role" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "role_authorization" ADD CONSTRAINT "role_authorization_role_id_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."role"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_authorization" ADD CONSTRAINT "role_authorization_company_code_id_company_code_id_fk" FOREIGN KEY ("company_code_id") REFERENCES "public"."company_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_authorization" ADD CONSTRAINT "role_authorization_building_id_building_id_fk" FOREIGN KEY ("building_id") REFERENCES "public"."building"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_authorization" ADD CONSTRAINT "role_authorization_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_authorization" ADD CONSTRAINT "role_authorization_contract_type_id_contract_type_id_fk" FOREIGN KEY ("contract_type_id") REFERENCES "public"."contract_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_authorization" ADD CONSTRAINT "role_authorization_permit_type_id_permit_type_id_fk" FOREIGN KEY ("permit_type_id") REFERENCES "public"."permit_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Roles made before authorization objects existed were not limited, so they keep "*" for each object.
INSERT INTO role_authorization (role_id, object) SELECT r.id, o.object FROM role r CROSS JOIN (VALUES ('company_code'), ('building'), ('space'), ('contract_type'), ('permit_type')) AS o (object);