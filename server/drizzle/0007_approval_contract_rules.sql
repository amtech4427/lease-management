-- One space can be held only once on any day.
ALTER TABLE space_allocation ADD CONSTRAINT space_allocation_no_overlap
  EXCLUDE USING gist (space_id WITH =, daterange(valid_from, valid_to, '[]') WITH &&);
--> statement-breakpoint
-- New permissions for standard roles that already exist. New installations get them from permissions.js.
INSERT INTO role_permission (role_id, permission)
SELECT r.id, p.permission FROM role r
JOIN (VALUES
  ('MASTER_DATA', 'contract.read'), ('FINANCE', 'contract.read'), ('VIEWER', 'contract.read'),
  ('LEASING_OFFICER', 'contract.read'), ('LEASING_OFFICER', 'contract.write'),
  ('LEASING_MANAGER', 'contract.read'), ('LEASING_MANAGER', 'contract.write')
) AS p (role_code, permission) ON p.role_code = r.code
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Contract numbers and one approval step for company codes that already exist.
INSERT INTO number_range (company_code_id, object_type, prefix, width)
SELECT id, 'contract', 'LC-', 5 FROM company_code
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO approval_step (company_code_id, step_no, role_id)
SELECT c.id, 1, r.id FROM company_code c JOIN role r ON r.code = 'LEASING_MANAGER';
--> statement-breakpoint
-- Offers submitted before approval existed now wait for it.
INSERT INTO approval_request (company_code_id, offer_revision_id, amount)
SELECT o.company_code_id, v.id, v.total_rent FROM lease_offer o
JOIN lease_offer_revision v ON v.offer_id = o.id AND v.is_current
WHERE o.status = 'submitted';
--> statement-breakpoint
INSERT INTO approval_request_step (request_id, step_no, role_id)
SELECT q.id, s.step_no, s.role_id FROM approval_request q JOIN approval_step s ON s.company_code_id = q.company_code_id;
