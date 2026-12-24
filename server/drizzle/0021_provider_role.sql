-- The code PROVIDER now belongs to the role of Product Support and Development (services/providerRole.js). A client's own role keeps everything else.
UPDATE role SET code = 'PROVIDER_' || id WHERE code = 'PROVIDER';--> statement-breakpoint
-- They were administrators until now. The next time they open the client they get their role.
DELETE FROM session WHERE user_id IN (SELECT id FROM app_user WHERE is_platform);
