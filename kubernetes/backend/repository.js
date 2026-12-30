// Manifeste lu dans un dépôt (module github / gitea). La liaison est enregistrée après une application réussie, avec les
// droits de l'appelant vérifiés par le cœur ; « Redéployer » relit le fichier (usage système) et applique comme d'habitude.
import { createHash } from 'node:crypto';
import { KubeError } from './validate.js';
import { MAX_MANIFEST } from './yaml.js';

const col = (ctx, inst) => ctx.db.forInstance(inst.id).collection('repository');
const keyOf = ({ source, repo, path }) => createHash('sha256').update(`${source}\n${repo}\n${path}`).digest('hex').slice(0, 24);
const repositories = (ctx) => { if (!ctx.repositories) throw new KubeError('no_repository_link', 409); return ctx.repositories; };

/** → { yaml, repository: { source, repo, path, ref, sha } } */
export async function loadManifest(ctx, { source, repo, ref, path }, principal) {
  const repos = repositories(ctx);
  const commit = await repos.resolve(source, repo, ref, principal);
  const yaml = await repos.readFile(source, repo, commit.sha, path, principal);
  if (yaml.length > MAX_MANIFEST) throw new KubeError('manifest_too_big', 400);
  return { yaml, repository: { source, repo, path, ref: commit.ref, sha: commit.sha } };
}

export async function saveBinding(ctx, inst, repository, namespace) {
  const key = keyOf(repository);
  await col(ctx, inst).updateOne({ key }, { $set: { key, ...repository, namespace: namespace ?? null, at: new Date().toISOString() } }, { upsert: true });
}

export async function listBindings(ctx, inst) {
  const rows = await col(ctx, inst).find({}).toArray();
  return rows.slice(0, 100).map(({ key, source, repo, path, ref, sha, namespace, at }) => ({ id: key, source, repo, path, ref, sha, namespace, at }));
}

/** Manifeste d'une liaison enregistrée, à sa dernière version : { manifest, namespace, repository }. */
export async function redeployInput(ctx, inst, id) {
  const link = await col(ctx, inst).findOne({ key: String(id) });
  if (!link) throw new KubeError('no_repository_link', 409);
  const { yaml, repository } = await loadManifest(ctx, link, null);
  return { manifest: yaml, namespace: link.namespace ?? undefined, repository };
}
