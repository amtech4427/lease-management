CREATE TABLE "notification" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "notification_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" bigint NOT NULL,
	"kind" varchar(12) NOT NULL,
	"offer_id" bigint,
	"contract_id" bigint,
	"version_no" smallint NOT NULL,
	"request_id" bigint,
	"step_id" bigint,
	"actor_id" bigint,
	"comment" varchar(1000),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "notification_kind" CHECK ("notification"."kind" in ('to_approve', 'assigned', 'approved', 'returned', 'rejected')),
	CONSTRAINT "notification_subject" CHECK (num_nonnulls("notification"."offer_id", "notification"."contract_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "workflow" DROP CONSTRAINT "workflow_kind";--> statement-breakpoint
ALTER TABLE "document" DROP CONSTRAINT "document_subject";--> statement-breakpoint
ALTER TABLE "document_type" DROP CONSTRAINT "document_type_signed";--> statement-breakpoint
ALTER TABLE "document" ADD COLUMN "offer_id" bigint;--> statement-breakpoint
ALTER TABLE "document" ADD COLUMN "offer_revision_id" bigint;--> statement-breakpoint
ALTER TABLE "document_type" ADD COLUMN "for_offers" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_offer_id_lease_offer_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."lease_offer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_contract_id_lease_contract_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."lease_contract"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_request_id_approval_request_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."approval_request"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_step_id_approval_request_step_id_fk" FOREIGN KEY ("step_id") REFERENCES "public"."approval_request_step"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_actor_id_app_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_user_idx" ON "notification" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "notification_step_idx" ON "notification" USING btree ("step_id");--> statement-breakpoint
CREATE INDEX "notification_request_idx" ON "notification" USING btree ("request_id");--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_offer_id_lease_offer_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."lease_offer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_offer_revision_id_lease_offer_revision_id_fk" FOREIGN KEY ("offer_revision_id") REFERENCES "public"."lease_offer_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_offer_idx" ON "document" USING btree ("offer_id");--> statement-breakpoint
ALTER TABLE "workflow" ADD CONSTRAINT "workflow_kind" CHECK ("workflow"."subject_kind" in ('offer', 'activation', 'amendment', 'renewal', 'termination'));--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_subject" CHECK (num_nonnulls("document"."offer_id", "document"."contract_id", "document"."building_id", "document"."space_id", "document"."permit_id") = 1);--> statement-breakpoint
-- An administrator may have made a type with this code already. It keeps its files under another one.
ALTER TABLE "document" DROP CONSTRAINT "document_document_type_document_type_code_fk";--> statement-breakpoint
UPDATE document SET document_type = 'SIGNED_OFFER_' || (SELECT id FROM document_type WHERE code = 'SIGNED_OFFER') WHERE document_type = 'SIGNED_OFFER';--> statement-breakpoint
UPDATE document_type SET code = 'SIGNED_OFFER_' || id WHERE code = 'SIGNED_OFFER';--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_document_type_document_type_code_fk" FOREIGN KEY ("document_type") REFERENCES "public"."document_type"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
INSERT INTO document_type (code, name, for_offers) VALUES ('SIGNED_OFFER', 'Signed offer letter', true);--> statement-breakpoint
INSERT INTO master_extension (company_code_id, document_type_id) SELECT c.id, x.id FROM company_code c, document_type x WHERE x.code = 'SIGNED_OFFER';--> statement-breakpoint
UPDATE document_type SET for_offers = true WHERE code = 'OTHER';--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_revision" CHECK (("document"."offer_revision_id" is not null) = ("document"."document_type" = 'SIGNED_OFFER'));--> statement-breakpoint
ALTER TABLE "document_type" ADD CONSTRAINT "document_type_signed_offer" CHECK ("document_type"."code" <> 'SIGNED_OFFER' or ("document_type"."for_offers" and not "document_type"."for_buildings" and not "document_type"."for_spaces" and not "document_type"."for_permits" and not "document_type"."for_contracts" and not "document_type"."is_blocked"));--> statement-breakpoint
ALTER TABLE "document_type" ADD CONSTRAINT "document_type_signed" CHECK ("document_type"."code" <> 'SIGNED_CONTRACT' or ("document_type"."for_contracts" and not "document_type"."for_buildings" and not "document_type"."for_spaces" and not "document_type"."for_permits" and not "document_type"."for_offers" and not "document_type"."is_blocked"));