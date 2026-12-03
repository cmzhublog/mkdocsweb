import { api } from './api.ts';
export class WorkspaceSaver {
  private pending: string | null = null;
  private running: Promise<void> | null = null;
  private last: string;
  private blocked = false;
  private current: number;
  private status: (saved: boolean, error?: string) => void;
  constructor(
    revision: number,
    initial: unknown,
    status: (saved: boolean, error?: string) => void,
  ) {
    this.current = revision;
    this.status = status;
    this.last = JSON.stringify(initial);
  }
  get dirty() {
    return this.pending !== null || this.running !== null;
  }
  get revision() {
    return this.current;
  }
  /** Adopt a workspace already persisted elsewhere, e.g. another page or a Git pull. */
  adopt(revision: number, workspace: unknown) {
    this.current = revision;
    this.pending = null;
    this.last = JSON.stringify(workspace);
    this.blocked = false;
    this.status(true);
  }
  enqueue(workspace: unknown) {
    const raw = JSON.stringify(workspace);
    if (this.pending === null && !this.running && raw === this.last) return;
    this.pending = raw;
    this.status(false);
  }
  async flush(): Promise<void> {
    if (this.blocked) throw new Error('自动保存已暂停，请先导出备份再刷新。');
    if (this.running) {
      await this.running;
      if (this.pending !== null) return this.flush();
      return;
    }
    this.running = (async () => {
      while (this.pending !== null) {
        const raw = this.pending;
        this.pending = null;
        try {
          const result = await api<{ revision: number }>('/workspace', 'PUT', {
            revision: this.current,
            workspace: JSON.parse(raw),
          });
          this.current = result.revision;
          this.last = raw;
        } catch (error) {
          if (this.pending === null) this.pending = raw;
          this.blocked = true;
          this.status(false, (error as Error).message);
          throw error;
        }
      }
      this.status(true);
    })();
    try {
      await this.running;
    } finally {
      this.running = null;
    }
  }
}
