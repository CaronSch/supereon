/** Snapshots of the running world in the origin private file system. Runs in the simulation worker only. */

/** The worker-only part of the file API that TypeScript's DOM library leaves out. */
interface SyncAccessHandle {
  read(buffer: Uint8Array): number;
  write(buffer: Uint8Array): number;
  truncate(size: number): void;
  getSize(): number;
  flush(): void;
  close(): void;
}

export interface SnapshotKey {
  /** Preset, seed and level. */
  world: string;
  year: number;
  /** The simulation build that wrote it. */
  build: string;
}

/** What the page was doing when it saved itself for a reload. */
export interface ReloadManifest {
  feature: { title: string; id: string };
  year: number;
  playing: boolean;
  /** Years per second; null means as fast as possible. */
  speed: number | null;
}

const DIRECTORY = "snapshots";
const MANIFEST = "reload.json";
const LOCK = "supereon-snapshots";
const LOCK_WAIT_MS = 3000;

const fileName = (key: SnapshotKey) => `${key.world}_${key.year}_${key.build}.snap`;

function parseName(name: string): SnapshotKey | null {
  const match = /^(.+)_(\d+)_(\w+)\.snap$/.exec(name);
  return match && { world: match[1], year: Number(match[2]), build: match[3] };
}

export class SnapshotStore {
  /** Runs file operations one after another, so a load sees every earlier save and delete. */
  private queue: Promise<unknown> = Promise.resolve();
  private droppedReported = false;

  private constructor(
    private directory: FileSystemDirectoryHandle,
    /** Stored snapshots by ascending year. */
    private keys: SnapshotKey[],
    private onError: (message: string) => void,
  ) {}

  static async open(onError: (message: string) => void): Promise<SnapshotStore> {
    await takeLock();
    const root = await navigator.storage.getDirectory();
    const directory = await root.getDirectoryHandle(DIRECTORY, { create: true });
    const store = new SnapshotStore(directory, [], onError);
    for await (const name of directory.keys()) {
      const key = parseName(name);
      if (key) store.insert(key);
    }
    return store;
  }

  list(): readonly SnapshotKey[] {
    return this.keys;
  }

  /** Never rejects: a full disk costs old snapshots, not the running world. Resolves to whether it was stored. */
  save(key: SnapshotKey, bytes: Uint8Array): Promise<boolean> {
    return this.enqueue(async () => {
      const name = fileName(key);
      for (;;) {
        try {
          await this.write(name, bytes);
          this.keys = this.keys.filter((other) => fileName(other) !== name);
          this.insert(key);
          return true;
        } catch (error) {
          const oldest = this.keys.find((other) => fileName(other) !== name);
          if (!isQuotaError(error) || !oldest) {
            await this.remove(name).catch(() => {});
            this.onError(`Could not save a snapshot: ${messageOf(error)}`);
            return false;
          }
          if (!this.droppedReported) {
            this.droppedReported = true;
            this.onError("Browser storage is full. The oldest snapshots are being dropped, so rewind reaches less far back.");
          }
          this.keys = this.keys.filter((other) => other !== oldest);
          await this.remove(fileName(oldest));
        }
      }
    });
  }

  load(key: SnapshotKey): Promise<Uint8Array> {
    return this.enqueue(() => this.read(fileName(key)));
  }

  /** The snapshots at or before `year`, nearest first. */
  async upTo(year: number): Promise<SnapshotKey[]> {
    await this.queue;
    return this.keys.filter((key) => key.year <= year).reverse();
  }

  /** Deletes every snapshot that doesn't match. */
  keepOnly(keep: (key: SnapshotKey) => boolean): Promise<void> {
    return this.enqueue(async () => {
      const dropped = this.keys.filter((key) => !keep(key));
      this.keys = this.keys.filter(keep);
      for (const key of dropped) await this.remove(fileName(key));
    });
  }

  writeManifest(manifest: ReloadManifest): Promise<void> {
    return this.enqueue(async () => {
      const draft = `${MANIFEST}.new`;
      await this.write(draft, new TextEncoder().encode(JSON.stringify(manifest)));
      const file = await this.directory.getFileHandle(draft);
      // Renaming is atomic, so a crash never leaves half a manifest.
      await (file as unknown as { move(name: string): Promise<void> }).move(MANIFEST);
    });
  }

  /** Null when there is none, or when it can't be read; the snapshots are still good then. */
  readManifest(): Promise<ReloadManifest | null> {
    return this.enqueue(async () => {
      try {
        const manifest = JSON.parse(new TextDecoder().decode(await this.read(MANIFEST)));
        if (typeof manifest?.year !== "number" || typeof manifest.feature?.id !== "string" || typeof manifest.feature.title !== "string") {
          throw new Error("it is incomplete");
        }
        return manifest;
      } catch (error) {
        if (isNotFound(error)) return null;
        this.onError(`The note about the last reload is damaged, so the newest snapshot is used: ${messageOf(error)}`);
        await this.remove(MANIFEST);
        return null;
      }
    });
  }

  deleteManifest(): Promise<void> {
    return this.enqueue(() => this.remove(MANIFEST));
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => {});
    return result;
  }

  private insert(key: SnapshotKey): void {
    this.keys.push(key);
    this.keys.sort((a, b) => a.year - b.year);
  }

  private async write(name: string, bytes: Uint8Array): Promise<void> {
    const file = await this.open(name, true);
    try {
      file.truncate(0);
      if (file.write(bytes) !== bytes.length) throw new DOMException("the disk is full", "QuotaExceededError");
      file.flush();
    } finally {
      file.close();
    }
  }

  private async read(name: string): Promise<Uint8Array> {
    const file = await this.open(name, false);
    try {
      const bytes = new Uint8Array(file.getSize());
      file.read(bytes);
      return bytes;
    } finally {
      file.close();
    }
  }

  private async open(name: string, create: boolean): Promise<SyncAccessHandle> {
    const handle = await this.directory.getFileHandle(name, { create });
    return (handle as unknown as { createSyncAccessHandle(): Promise<SyncAccessHandle> }).createSyncAccessHandle();
  }

  private async remove(name: string): Promise<void> {
    try {
      await this.directory.removeEntry(name);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }
}

/** Held until the worker ends. Two tabs writing the same world would delete each other's snapshots. */
function takeLock(): Promise<void> {
  return new Promise((resolve, reject) => {
    navigator.locks
      // During a reload the previous page may hold the lock for a moment longer.
      .request(LOCK, { signal: AbortSignal.timeout(LOCK_WAIT_MS) }, () => {
        resolve();
        return new Promise(() => {});
      })
      .catch(() => reject(new Error("the world is already open in another tab")));
  });
}

function isNotFound(error: unknown): boolean {
  return error instanceof DOMException && error.name === "NotFoundError";
}

function isQuotaError(error: unknown): boolean {
  return error instanceof Error && error.name === "QuotaExceededError";
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
