-- Periods of one tax code or one space cannot overlap.
ALTER TABLE tax_rate ADD CONSTRAINT tax_rate_no_overlap
  EXCLUDE USING gist (tax_code_id WITH =, daterange(valid_from, valid_to, '[]') WITH &&);
--> statement-breakpoint
ALTER TABLE space_rate ADD CONSTRAINT space_rate_no_overlap
  EXCLUDE USING gist (space_id WITH =, daterange(valid_from, valid_to, '[]') WITH &&);
--> statement-breakpoint
-- Installations from before this version had one measurement type, used as leasable area.
UPDATE measurement_type SET is_leasable = true WHERE id = (SELECT min(id) FROM measurement_type);
--> statement-breakpoint
-- New permissions for standard roles that already exist. New installations get them from permissions.js.
INSERT INTO role_permission (role_id, permission)
SELECT r.id, p.permission FROM role r
JOIN (VALUES
  ('MASTER_DATA', 'finance.read'), ('MASTER_DATA', 'partner.read'), ('MASTER_DATA', 'partner.write'),
  ('LEASING_OFFICER', 'finance.read'), ('LEASING_OFFICER', 'partner.read'), ('LEASING_OFFICER', 'partner.write'),
  ('LEASING_MANAGER', 'finance.read'), ('LEASING_MANAGER', 'partner.read'),
  ('FINANCE', 'finance.read'), ('FINANCE', 'finance.write'), ('FINANCE', 'partner.read'), ('FINANCE', 'partner.write'),
  ('VIEWER', 'finance.read'), ('VIEWER', 'partner.read')
) AS p (role_code, permission) ON p.role_code = r.code
ON CONFLICT DO NOTHING;
