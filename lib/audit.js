module.exports = function (db, action, details, staff) {
  if (!db.auditLog) db.auditLog = [];
  db.auditLog.unshift({
    ts: new Date().toISOString(),
    action: action,
    details: details || '',
    ...(staff && { staffId: staff.id, role: staff.role })
  });
};
