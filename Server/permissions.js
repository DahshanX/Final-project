// Account types and what they may do.
// The admin may do everything. Managing accounts can't be given to anyone else.

export const PERMISSIONS = {
  'limits.edit': 'Change all limits',
  'limits.air': 'Change gas and air quality limits',
  'names.edit': 'Change names and help texts',
  'arm.move': 'Move and STOP the arm',
  'arm.stop': 'Press STOP',
  'arm.release': 'Release STOP',
  'macros.edit': 'Record and delete macros',
  'alarms.ack': 'Acknowledge alarms',
  'notes.write': 'Write repair notes',
  'tickets.work': 'Make and close repair tickets',
  'data.export': 'Export data',
  'details.view': 'See server details',
  'log.view': 'See the activity log'
};

export const ROLES = {
  admin: { name: 'Admin', permissions: [...Object.keys(PERMISSIONS), 'users.manage'] },
  engineer: { name: 'Engineer', permissions: ['limits.edit', 'names.edit', 'arm.move', 'arm.stop', 'macros.edit', 'tickets.work', 'data.export'] },
  safety: { name: 'Safety officer', permissions: ['arm.stop', 'arm.release', 'limits.air', 'alarms.ack', 'log.view', 'tickets.work', 'data.export'] },
  operator: { name: 'Operator', permissions: ['arm.move', 'arm.stop', 'alarms.ack', 'data.export'] },
  technician: { name: 'Technician', permissions: ['alarms.ack', 'notes.write', 'details.view', 'tickets.work', 'data.export'] },
  viewer: { name: 'Viewer', permissions: [] },
  custom: { name: 'Custom', permissions: null }          // the admin picks them per person
};

// ---------- Changed by the admin (users.js saves them) ----------
export const EDITABLE = Object.keys(ROLES).filter((role) => role !== 'admin' && role !== 'custom');
export const DEFAULTS = Object.fromEntries(EDITABLE.map((role) => [role, ROLES[role].permissions]));

// Known permissions, always in the same order. Who moves the arm can always stop it.
export const tidy = (list) => Object.keys(PERMISSIONS).filter((key) =>
  list.includes(key) || (key === 'arm.stop' && list.includes('arm.move')));

export const permissionsOf = (user) => ROLES[user.role]?.permissions ?? user.permissions ?? [];
export const can = (user, permission) => permissionsOf(user).includes(permission);
