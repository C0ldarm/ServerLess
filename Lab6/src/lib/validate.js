const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

const isText = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

export function validateUser(input) {
  const errors = [];
  if (!input.userId) errors.push('userId is required');
  else if (!ID.test(String(input.userId))) errors.push('userId must be 1-64 chars [A-Za-z0-9_-]');
  if (!isText(input.name, 100)) errors.push('name is required, max 100 chars');
  if (!EMAIL.test(input.email ?? '')) errors.push('email is not valid');
  return errors;
}

export function validateOrg(input) {
  const errors = [];
  if (!input.orgId) errors.push('orgId is required');
  else if (!ID.test(String(input.orgId))) errors.push('orgId must be 1-64 chars [A-Za-z0-9_-]');
  if (!isText(input.name, 100)) errors.push('name is required, max 100 chars');
  if (input.description !== undefined
      && (typeof input.description !== 'string' || input.description.length > 500)) {
    errors.push('description must be a string, max 500 chars');
  }
  return errors;
}

export function validateVersion(version) {
  return Number.isInteger(version) && version >= 1
    ? []
    : ['version is required and must be a positive integer'];
}
