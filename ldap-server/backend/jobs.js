import { runtime } from './state.js';

/** Toutes les 10 s : rapproche les écoutes et l'arbre de la configuration, évalue la santé. */
export async function sync(instance) {
  return runtime.sync(instance);
}
