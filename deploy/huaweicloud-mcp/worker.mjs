// Each request selects an explicit preconfigured profile in an isolated process.
process.once('message', async ({ args }) => {
  try {
    const { callTool } = await import('huaweicloud-devkit/plugins/huaweicloud-core/src/tools.mjs');
    const result = await callTool('huaweicloud_run_readonly_command', {
      args,
      timeoutMs: 25000,
      maxRetries: 0,
    });
    // Only the raw API body leaves the worker; plans and stderr may contain secrets.
    process.send({
      ok: result.ok === true,
      raw: result.stdout ?? '',
      truncated: !!result.outputFile,
    });
  } catch {
    process.send({ ok: false });
  }
});
