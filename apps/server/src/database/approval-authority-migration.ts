export const approvalAuthorityMigration={version:21,sql:`
CREATE TABLE erp_request_authority_policy (id SMALLINT PRIMARY KEY CHECK(id=1), enabled BOOLEAN NOT NULL DEFAULT false, version INTEGER NOT NULL DEFAULT 1 CHECK(version>0));
INSERT INTO erp_request_authority_policy(id) VALUES(1);
CREATE TABLE erp_request_approver_limits (user_id UUID PRIMARY KEY REFERENCES erp_users(id), limit_inr NUMERIC(18,2) NOT NULL CHECK(limit_inr>=0));
`};
