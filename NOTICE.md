# Third-party notices

`dsh-tree-session` is a community plugin for DeepSeek Harness (DSH). It is not
an official DeepSeek release.

## Derived works

- `lib/` (tree-session core) is derived from
  [`sluminositys/dsh-nested-followups`](https://github.com/sluminositys/dsh-nested-followups),
  Copyright (c) 2026 sluminositys, MIT License.
- `vendor/dsh-tree-session-persistence/` contains a local fork of the DSH
  official `@deepseek-ai/dsh-session-persistence-jsonl` backend,
  Copyright (c) 2026 DeepSeek, MIT License.
- `vendor/dsh-tree-session-ui-conversation/`,
  `vendor/dsh-tree-session-ui-chat/`, and
  `vendor/dsh-tree-session-ui-workspace/` are local forks of the corresponding
  DeepSeek Harness official UI packages, Copyright (c) 2026 DeepSeek, MIT
  License.

The original MIT license texts are retained inside the relevant vendor package
directories and in `vendor/LICENSE.dsh-nested-followups`. The bundled runtime
packages also carry their `LICENSE` files inside the published npm tarball.

## DeepSeek Harness

DeepSeek Harness and its official packages are distributed under the MIT
License by DeepSeek. This repository does not modify or redistribute the
official DSH installation; it installs a DSH bundle whose patch layer disables
selected official rows and mounts the local replacement packages.
