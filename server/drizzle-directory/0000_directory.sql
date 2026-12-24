CREATE TABLE "client" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "client_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" varchar(20) NOT NULL,
	"name" varchar(120) NOT NULL,
	"database_name" varchar(60) NOT NULL,
	"files_folder" varchar(60) NOT NULL,
	"time_zone" varchar(60) DEFAULT 'UTC' NOT NULL,
	"brand_color" varchar(7),
	"logo_file" varchar(200),
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "client_code_unique" UNIQUE("code"),
	CONSTRAINT "client_database_name_unique" UNIQUE("database_name"),
	CONSTRAINT "client_files_folder_unique" UNIQUE("files_folder")
);
--> statement-breakpoint
CREATE TABLE "client_choice" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "client_choice_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"admin_id" bigint NOT NULL,
	"client_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_admin" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "platform_admin_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"email" varchar(254) NOT NULL,
	"display_name" varchar(120) NOT NULL,
	"password_hash" varchar(100) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"failed_logins" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_admin_client" (
	"admin_id" bigint NOT NULL,
	"client_id" bigint NOT NULL,
	CONSTRAINT "platform_admin_client_admin_id_client_id_pk" PRIMARY KEY("admin_id","client_id")
);
--> statement-breakpoint
CREATE TABLE "platform_session" (
	"token_hash" varchar(64) PRIMARY KEY NOT NULL,
	"admin_id" bigint NOT NULL,
	"csrf_token" varchar(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "client_choice" ADD CONSTRAINT "client_choice_admin_id_platform_admin_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."platform_admin"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_choice" ADD CONSTRAINT "client_choice_client_id_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."client"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_admin_client" ADD CONSTRAINT "platform_admin_client_admin_id_platform_admin_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."platform_admin"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_admin_client" ADD CONSTRAINT "platform_admin_client_client_id_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."client"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_session" ADD CONSTRAINT "platform_session_admin_id_platform_admin_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."platform_admin"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "platform_admin_email_key" ON "platform_admin" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "platform_session_admin_idx" ON "platform_session" USING btree ("admin_id");--> statement-breakpoint
CREATE INDEX "platform_session_expiry_idx" ON "platform_session" USING btree ("expires_at");