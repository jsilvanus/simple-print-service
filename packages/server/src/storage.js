import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,200}$/;

/**
 * Storage adapter for media files (leaflet PDFs). Keys are relative paths.
 * Implementations: LocalStorage (disk). An S3 adapter with the same methods comes later.
 * @typedef {object} Storage
 * @property {(key: string, data: Buffer) => Promise<void>} put
 * @property {(key: string) => Promise<Buffer>} get
 * @property {(key: string) => Promise<void>} remove
 */

/** Disk storage under one root directory. */
export class LocalStorage {
  /** @param {string} root Directory that holds all stored files. */
  constructor(root) {
    this.root = resolve(root);
  }

  /**
   * @param {string} key
   * @returns {string} Absolute path inside the root.
   */
  #pathFor(key) {
    if (typeof key !== "string" || !KEY_PATTERN.test(key) || key.includes("..")) {
      throw new Error("invalid storage key");
    }
    const full = resolve(join(this.root, key));
    if (!full.startsWith(this.root + sep)) throw new Error("invalid storage key");
    return full;
  }

  /** @param {string} key @param {Buffer} data */
  async put(key, data) {
    const file = this.#pathFor(key);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data);
  }

  /** @param {string} key @returns {Promise<Buffer>} */
  async get(key) {
    return readFile(this.#pathFor(key));
  }

  /** Removes a file; a missing file is not an error. @param {string} key */
  async remove(key) {
    await rm(this.#pathFor(key), { force: true });
  }
}
