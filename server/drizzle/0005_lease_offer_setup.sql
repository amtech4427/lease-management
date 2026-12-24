-- New permissions for standard roles that already exist. New installations get them from permissions.js.
INSERT INTO role_permission (role_id, permission)
SELECT r.id, p.permission FROM role r
JOIN (VALUES
  ('MASTER_DATA', 'setup.read'), ('MASTER_DATA', 'offer.read'),
  ('LEASING_OFFICER', 'setup.read'), ('LEASING_OFFICER', 'offer.read'), ('LEASING_OFFICER', 'offer.write'),
  ('LEASING_MANAGER', 'setup.read'), ('LEASING_MANAGER', 'offer.read'), ('LEASING_MANAGER', 'offer.write'),
  ('FINANCE', 'setup.read'), ('FINANCE', 'offer.read'),
  ('VIEWER', 'setup.read'), ('VIEWER', 'offer.read')
) AS p (role_code, permission) ON p.role_code = r.code
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Offer numbers for company codes that already exist.
INSERT INTO number_range (company_code_id, object_type, prefix, width)
SELECT id, 'offer', 'LO-', 5 FROM company_code
ON CONFLICT DO NOTHING;
