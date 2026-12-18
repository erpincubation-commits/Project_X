export const splitAwardMigration={version:17,sql:`
CREATE TABLE erp_order_request_allocations (
 order_line_id UUID PRIMARY KEY REFERENCES erp_order_lines(id),
 request_line_id UUID NOT NULL REFERENCES erp_purchase_request_lines(id)
);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM erp_order_lines l JOIN erp_purchase_orders o ON o.id=l.order_id WHERE (SELECT count(*) FROM erp_purchase_request_lines r WHERE r.request_id=o.request_id AND r.item_id=l.item_id)<>1) THEN
  RAISE EXCEPTION 'Cannot safely backfill order request allocations';
 END IF;
END $$;
INSERT INTO erp_order_request_allocations(order_line_id,request_line_id)
 SELECT l.id,r.id FROM erp_order_lines l JOIN erp_purchase_orders o ON o.id=l.order_id JOIN erp_purchase_request_lines r ON r.request_id=o.request_id AND r.item_id=l.item_id;
CREATE INDEX erp_order_request_allocations_request ON erp_order_request_allocations(request_line_id);
CREATE TRIGGER erp_order_request_allocations_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON erp_order_request_allocations FOR EACH STATEMENT EXECUTE FUNCTION erp_reject_audit_change();
ALTER TABLE erp_purchase_orders DROP CONSTRAINT erp_purchase_orders_request_id_key;
`};
