export type AppView = 'dashboard' | 'mkdocsme' | 'ai' | 'jenkins' | 'huaweicloud';

export function readNavigation(search: string): { view: AppView; git: boolean } {
  const params = new URLSearchParams(search);
  const view = params.get('app') === 'huaweicloud' ? 'huaweicloud' : params.get('app') === 'jenkins' ? 'jenkins' : params.get('app') === 'mkdocsme' ? 'mkdocsme' : params.get('app') === 'ai' ? 'ai' : 'dashboard';
  return { view, git: view === 'mkdocsme' && params.get('panel') === 'git' };
}

export function appURL(view: AppView, git = false): string {
  return view === 'dashboard' ? './' : view === 'huaweicloud' ? '?app=huaweicloud' : view === 'jenkins' ? '?app=jenkins' : view === 'ai' ? '?app=ai' : `?app=mkdocsme${git ? '&panel=git' : ''}`;
}
