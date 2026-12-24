-- What the admin changed about an account type; the defaults are in permissions.js
CREATE TABLE role_permissions (
  role text PRIMARY KEY,
  permissions text[] NOT NULL
);
