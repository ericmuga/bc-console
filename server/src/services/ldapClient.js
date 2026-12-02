import ldap from 'ldapjs';
import logger from './logger.js';

export function isPlainLdapTestAllowed(endpoint) {
  return endpoint.protocol === 'ldap:' &&
    (!endpoint.port || endpoint.port === '389') &&
    process.env.HOST === '127.0.0.1' &&
    (process.env.AD_PLAINTEXT_TEST_UNTIL === 'manual' ||
      Date.now() < Date.parse(process.env.AD_PLAINTEXT_TEST_UNTIL));
}

export function createManagedLdapClient(options, { allowPlainTest = false } = {}) {
  if (process.env.INCIDENT_LOCKDOWN !== 'false') {
    throw new Error('LDAP is disabled during incident lockdown.');
  }
  const urls = Array.isArray(options.url) ? options.url : [options.url];
  if (!urls.length || urls.some(url => {
    const endpoint = new URL(url);
    return endpoint.protocol !== 'ldaps:' && !(allowPlainTest && isPlainLdapTestAllowed(endpoint));
  }) ||
      process.env.AD_TLS_REJECT_UNAUTHORIZED === 'false' ||
      process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
      options.tlsOptions?.rejectUnauthorized === false) {
    throw new Error('LDAP requires LDAPS with certificate verification.');
  }
  const client = ldap.createClient({
    ...options,
    tlsOptions: { ...options.tlsOptions, rejectUnauthorized: true },
  });
  // ldapjs emits client-level errors independently of bind/search callbacks.
  // Keep this listener for the entire lifetime, including late teardown events.
  client.on('error', error => {
    logger.warn('LDAP connection error', { code: error.code });
    // Also release queued operations when a connection fails before binding.
    if (!client.destroyed) {
      try { client.destroy(); } catch {}
    }
  });
  return client;
}
