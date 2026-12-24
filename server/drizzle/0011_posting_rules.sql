-- A journal balances and adds up to its total. Checked at the end of the transaction, when all its lines are there.
CREATE FUNCTION journal_must_balance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  entry bigint := CASE WHEN TG_TABLE_NAME = 'journal_entry' THEN (to_jsonb(NEW)->>'id')::bigint ELSE (to_jsonb(NEW)->>'entry_id')::bigint END;
  total numeric;
  debits numeric;
  credits numeric;
BEGIN
  SELECT total_amount INTO total FROM journal_entry WHERE id = entry;
  SELECT coalesce(sum(debit), 0), coalesce(sum(credit), 0) INTO debits, credits FROM journal_line WHERE entry_id = entry;
  IF debits = 0 OR debits <> credits OR debits <> total THEN
    RAISE EXCEPTION 'journal % does not balance: total %, debit %, credit %', entry, total, debits, credits USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_entry_balances AFTER INSERT ON journal_entry
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION journal_must_balance();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_line_balances AFTER INSERT ON journal_line
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION journal_must_balance();
--> statement-breakpoint
-- Posted journals are corrected by reversing them. Only what the ERP answered can still change.
CREATE FUNCTION journal_is_permanent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  answer text[] := ARRAY['erp_status', 'export_batch_id', 'erp_document_no', 'erp_message', 'erp_answered_at'];
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'journal_entry' AND to_jsonb(NEW) - answer = to_jsonb(OLD) - answer THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'posted journals cannot be changed or deleted';
END $$;
--> statement-breakpoint
CREATE TRIGGER journal_entry_permanent BEFORE UPDATE OR DELETE ON journal_entry
  FOR EACH ROW EXECUTE FUNCTION journal_is_permanent();
--> statement-breakpoint
CREATE TRIGGER journal_line_permanent BEFORE UPDATE OR DELETE ON journal_line
  FOR EACH ROW EXECUTE FUNCTION journal_is_permanent();
--> statement-breakpoint
-- New permissions for standard roles that already exist. New installations get them from permissions.js.
INSERT INTO role_permission (role_id, permission)
SELECT r.id, p.permission FROM role r
JOIN (VALUES
  ('MASTER_DATA', 'posting.read'), ('LEASING_OFFICER', 'posting.read'), ('LEASING_MANAGER', 'posting.read'), ('VIEWER', 'posting.read'),
  ('FINANCE', 'posting.read'), ('FINANCE', 'posting.write')
) AS p (role_code, permission) ON p.role_code = r.code
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Numbers for company codes that already exist.
INSERT INTO number_range (company_code_id, object_type, prefix, width)
SELECT c.id, n.object_type, n.prefix, n.width FROM company_code c
CROSS JOIN (VALUES ('posting_run', 'PR-', 5), ('journal', 'JE-', 6), ('export', 'EX-', 5)) AS n (object_type, prefix, width)
ON CONFLICT DO NOTHING;
