import { service } from '../hosted.mjs';

// Match Blob's conditional writes and JSON boundary without any account or network access.
export function fixture() {
  const files = new Map();
  let serial = 0;
  const db = {
    async read(key) {
      const file = files.get(key);
      return file && { tag: file.tag, value: JSON.parse(file.body) };
    },
    async write(key, value, tag) {
      if ((files.get(key)?.tag ?? null) !== (tag ?? null)) return false;
      files.set(key, { tag: String(++serial), body: JSON.stringify(value) });
      return true;
    },
  };
  const call = (route, id, body) => service(db, route, body ? 'POST' : 'GET', id, body);
  const create = async (body = { name: 'Build', tasks: ['One', 'Two'] }) => (await call('create', null, body)).id;
  return { db, call, create };
}
