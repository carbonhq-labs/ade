export const resourceAccess = (table, member) => `(${table}.creator=${member} OR ${table}.audience='workspace' OR
  (${table}.audience='specific' AND EXISTS (SELECT 1 FROM grants g WHERE g.resource=${table}.id AND g."user"=${member})))`;
