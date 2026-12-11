# CI 中的 Host 与证书夹具

启动云端 Host 的测试需要独立的状态目录、证书和子进程。夹具启动失败时也要回收这些资源，否则本用例已经报错，Node 测试进程仍可能等待已监听的服务。

## 启动与收尾

- 每个用例创建自己的临时状态目录。用 [provideCloudCa](../test/cloud-ca-fixture.mjs) 准备证书，默认在该目录的 `test-ca/` 生成材料。显式传入的 `baseDir` 也应专属于当前用例。
- 从创建第一个资源起登记清理。Host 就绪探针同时观察子进程退出状态，启动或配对失败时关闭已创建的监听器及子进程。子进程退出后再清理目录。[Host 进程测试](../test/host-cloud-ca-tls.test.mjs)
- 测试根证书使用夹具自带的 `ca.cnf` 和 `root_ca` 扩展段。2026-11-24 的复现表明，系统默认扩展与命令行扩展叠加可能生成重复的 BasicConstraints 和 KeyUsage，导致 Node 将根判为非 CA。夹具修正生成方式，Host 保留严格的证书检查。

## 验证

在 Along 仓库根目录运行 `node --test test/ca-tls-material.test.mjs test/host-cloud-ca-tls.test.mjs`，检查有效材料可加载、无效材料被拒和 Host 实际启动行为。完整 CI 入口为 `npm run check`。
