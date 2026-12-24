-- Rules PostgreSQL enforces that the schema files cannot express.
CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint
ALTER TABLE space_measurement ADD CONSTRAINT space_measurement_no_overlap
  EXCLUDE USING gist (
    space_id WITH =,
    measurement_type_id WITH =,
    daterange(valid_from, valid_to, '[]') WITH &&
  );
--> statement-breakpoint
CREATE FUNCTION change_log_is_permanent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'change_log rows cannot be changed or deleted';
END $$;
--> statement-breakpoint
CREATE TRIGGER change_log_permanent BEFORE UPDATE OR DELETE ON change_log
  FOR EACH ROW EXECUTE FUNCTION change_log_is_permanent();
