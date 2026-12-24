CREATE TABLE "client_request" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "client_request_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"kind" varchar(10) NOT NULL,
	"code" varchar(20) NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"password_hash" varchar(100),
	"state" varchar(10) DEFAULT 'waiting' NOT NULL,
	"message" varchar(1000),
	"requested_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "client_request_kind" CHECK ("client_request"."kind" in ('add', 'open')),
	CONSTRAINT "client_request_state" CHECK ("client_request"."state" in ('waiting', 'working', 'done', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "platform_log" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "platform_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"admin_id" bigint,
	"action" varchar(30) NOT NULL,
	"client_id" bigint,
	"person_id" bigint,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "client" ADD COLUMN "support_access" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_admin" ADD COLUMN "team" varchar(20) DEFAULT 'support' NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_admin" ADD COLUMN "must_change_password" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "client_request" ADD CONSTRAINT "client_request_requested_by_platform_admin_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."platform_admin"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_log" ADD CONSTRAINT "platform_log_admin_id_platform_admin_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."platform_admin"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_log" ADD CONSTRAINT "platform_log_client_id_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."client"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_log" ADD CONSTRAINT "platform_log_person_id_platform_admin_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."platform_admin"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "client_request_open_key" ON "client_request" USING btree ("code") WHERE "client_request"."state" in ('waiting', 'working');--> statement-breakpoint
CREATE INDEX "platform_log_created_idx" ON "platform_log" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "platform_admin" ADD CONSTRAINT "platform_admin_team" CHECK ("platform_admin"."team" in ('development', 'support'));