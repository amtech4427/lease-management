-- New permissions for roles that already exist. New installations get them from permissions.js.
INSERT INTO role_permission (role_id, permission)
SELECT r.id, p.permission FROM role r
JOIN (VALUES
  ('MASTER_DATA', 'report.read'), ('LEASING_OFFICER', 'report.read'), ('LEASING_MANAGER', 'report.read'), ('FINANCE', 'report.read'), ('VIEWER', 'report.read'),
  ('LEASING_MANAGER', 'report.write'), ('FINANCE', 'report.write')
) AS p (role_code, permission) ON p.role_code = r.code
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Reports to start with. People can change or delete them like their own.
INSERT INTO report (name, description, source, is_shared, definition) VALUES
('Rent by month', 'Rent billed to each tenant over the next 12 months, without charges, deposits and tax.', 'payments', true,
 '{"source":"payments","rows":[{"field":"partner"},{"field":"contract"}],"across":{"field":"billingDate","grain":"month"},"values":[{"field":"net","fn":"sum"}],"filters":[{"field":"conditionKind","op":"in","values":["rent"]},{"field":"billingDate","op":"period","period":"next_12_months"}],"subtotals":false,"sort":null}'),
('Expected collections', 'What falls due each month, with tax and without the tax tenants are expected to withhold.', 'payments', true,
 '{"source":"payments","rows":[{"field":"dueDate","grain":"month"}],"across":null,"values":[{"field":"net","fn":"sum"},{"field":"tax","fn":"sum"},{"field":"withholding","fn":"sum"},{"field":"toCollect","fn":"sum"}],"filters":[{"field":"dueDate","op":"period","period":"next_12_months"}],"subtotals":false,"sort":null}'),
('Rent roll', 'Every active lease with its spaces, dates, area and rent.', 'contracts', true,
 '{"source":"contracts","rows":[{"field":"partner"},{"field":"contract"},{"field":"spaces"},{"field":"startDate","grain":"day"},{"field":"endDate","grain":"day"}],"across":null,"values":[{"field":"leasedArea","fn":"sum"},{"field":"totalRent","fn":"sum"}],"filters":[{"field":"contractStatus","op":"in","values":["active"]}],"subtotals":false,"sort":null}'),
('Income by month', 'Posted income of this year by account.', 'journalLines', true,
 '{"source":"journalLines","rows":[{"field":"account"}],"across":{"field":"postingDate","grain":"month"},"values":[{"field":"income","fn":"sum"}],"filters":[{"field":"accountType","op":"in","values":["income"]},{"field":"postingDate","op":"period","period":"this_year"}],"subtotals":false,"sort":null}'),
('Account totals', 'Debit, credit and balance of everything posted this year.', 'journalLines', true,
 '{"source":"journalLines","rows":[{"field":"accountType"},{"field":"account"}],"across":null,"values":[{"field":"debit","fn":"sum"},{"field":"credit","fn":"sum"},{"field":"balance","fn":"sum"}],"filters":[{"field":"postingDate","op":"period","period":"this_year"}],"subtotals":true,"sort":null}'),
('Output tax', 'Posted output tax of this year with the amount it was calculated on.', 'journalLines', true,
 '{"source":"journalLines","rows":[{"field":"taxCode"},{"field":"postingDate","grain":"month"}],"across":null,"values":[{"field":"taxBase","fn":"sum"},{"field":"outputTax","fn":"sum"}],"filters":[{"field":"lineKind","op":"in","values":["output_tax"]},{"field":"postingDate","op":"period","period":"this_year"}],"subtotals":true,"sort":null}'),
('Area by building', 'Leasable area of each building by occupancy today.', 'spaces', true,
 '{"source":"spaces","rows":[{"field":"building"}],"across":{"field":"spaceStatus"},"values":[{"field":"area","fn":"sum"}],"filters":[],"subtotals":false,"sort":null}');
