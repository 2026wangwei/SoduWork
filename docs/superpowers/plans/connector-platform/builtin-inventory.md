# 内置连接器去留清单 · Bundled connector inventory

[中文说明](builtins.zh-CN.md) · [English guide](builtins.md)

**59** 个连接器 / providers · **221** 个工具 / tools · **142** 个候选读取 / potential reads · **24** 个宿主保留 / host only · **55** 个非只读 / non-read · **10** 个已桥接 / bridged.

候选只读已扣除宿主专用工具，含数据库 ping。实际授权可能更小。数字依次为候选读取、宿主保留、非只读和已桥接。已桥接是候选读取的子集。点击名称可查看声明，所有结论仅基于本地源码。

Counts show potential reads (including database ping), host-only reads, non-reads and the bridged subset of potential reads. Individual grants can narrow access. Names link to the local source definitions.

- **Hold** 优先复核是否下架默认入口，保留旧连接 / Review default visibility first, preserve existing connections.
- **Pilot** 部分只读试点 / Limited read pilot. **Driver** 保留专用驱动 / Retain dedicated execution.
- **Project** 需审核字段与范围 / Review projection and scope. **POST** 需固定只读请求 / Pin read-only requests.
- **SOQL, URL, MCP, GraphQL** 先复核查询、凭据位置或双协议 / Review query policy, credential placement or dual paths.
- **配置 / Config** 仅配置检查。**探测 / Probe** 有探测路径，未调用。Availability of a probe does not prove authentication or business access.
- **未测 / Untested** 声明自述未做真实连接实测。**待核 / Unknown** 缺少本次可核实的验收记录。Neither label proves the current state of any live service.

业务分级见[验收说明](quality.zh-CN.md)。仅已验证列出的工具通过验收。See [quality levels](quality.md) for the scope of each status.

| 连接器 / Provider | 业务 / Quality | 执行 / Runtime | 读 / 宿主 / 非读 / 桥接 | 方案 / Decision | 探测 / Check | 原声明 / Source | 候选读取 / Potential reads |
|---|---|---|---|---|---|---|---|
| [ElevenLabs](../../../../skills/mcp-tools/connectors/providers/elevenlabs.json) | 待验证 · 搜索可见 | HTTP | 1 / 1 / 1 / 0 | Hold | 探测 | 未测 | `list_voices` |
| [可灵 Kling](../../../../skills/mcp-tools/connectors/providers/kling.json) | 待验证 · 搜索可见 | Special | 1 / 0 / 1 / 0 | Hold | **配置** | 未测 | `get_video_task` |
| [Runway](../../../../skills/mcp-tools/connectors/providers/runway.json) | 待验证 · 搜索可见 | HTTP | 1 / 1 / 1 / 0 | Hold | 探测 | 未测 | `get_task` |
| [火山方舟 Ark](../../../../skills/mcp-tools/connectors/providers/volcengine-ark.json) | 待验证 · 搜索可见 | HTTP | 1 / 0 / 2 / 0 | Hold | **配置** | 未测 | `get_video_task` |
| [Gmail](../../../../skills/mcp-tools/connectors/providers/gmail.json) | 试验中 | HTTP | 3 / 0 / 1 / 2 | Pilot | 探测 | 未测 | `list_labels`, `list_messages`, `get_message` |
| [Google Drive](../../../../skills/mcp-tools/connectors/providers/google-drive.json) | 试验中 | HTTP | 2 / 0 / 1 / 2 | Pilot | 探测 | 未测 | `list_files`, `get_file_metadata` |
| [HubSpot](../../../../skills/mcp-tools/connectors/providers/hubspot.json) | 试验中 | HTTP | 3 / 0 / 1 / 2 | Pilot | **配置** | 未测 | `list_contacts`, `get_contact`, `list_companies` |
| [Jira Cloud](../../../../skills/mcp-tools/connectors/providers/jira.json) | 试验中 | HTTP | 2 / 1 / 1 / 2 | Pilot | 探测 | 未测 | `search_issues_jql`, `get_issue` |
| [MongoDB](../../../../skills/mcp-tools/connectors/providers/mongodb.json) | 试验中 | DB | 3 / 0 / 2 / 1 | Pilot | 探测 | 待核 | `ping`, `list_collections`, `find_documents` |
| [MySQL](../../../../skills/mcp-tools/connectors/providers/mysql.json) | 试验中 | DB | 4 / 0 / 2 / 1 | Pilot | 探测 | 待核 | `list_tables`, `describe_table`, `read_rows`, `query_sql` |
| [Linear](../../../../skills/mcp-tools/connectors/providers/linear.json) | 待验证 | HTTP | 2 / 1 / 1 / 0 | MCP + GraphQL | 探测 | 未测 | `list_teams`, `list_issues` |
| [Salesforce](../../../../skills/mcp-tools/connectors/providers/salesforce.json) | 待验证 | HTTP | 1 / 1 / 1 / 0 | SOQL | 探测 | 未测 | `query_soql` |
| [Shopify](../../../../skills/mcp-tools/connectors/providers/shopify.json) | 待验证 | HTTP | 2 / 1 / 1 / 0 | GraphQL | **配置** | 未测 | `list_products`, `get_product` |
| [Telegram Bot API](../../../../skills/mcp-tools/connectors/providers/telegram.json) | 待验证 | HTTP | 1 / 1 / 2 / 0 | URL path | 探测 | 未测 | `get_chat` |
| [Trello](../../../../skills/mcp-tools/connectors/providers/trello.json) | 待验证 | HTTP | 2 / 1 / 1 / 0 | URL query | 探测 | 未测 | `list_my_boards`, `list_board_cards` |
| [阿里云 ECS](../../../../skills/mcp-tools/connectors/providers/aliyun-ecs.json) | 待验证 | Cloud | 3 / 0 / 0 / 0 | Driver | 探测 | 待核 | `describe_regions`, `describe_instances`, `describe_images` |
| [Amazon EC2](../../../../skills/mcp-tools/connectors/providers/aws-ec2.json) | 待验证 | Cloud | 3 / 0 / 0 / 0 | Driver | 探测 | 待核 | `describe_regions`, `describe_instances`, `describe_images` |
| [Microsoft Azure](../../../../skills/mcp-tools/connectors/providers/azure.json) | 待验证 | Cloud | 3 / 0 / 0 / 0 | Driver | 探测 | 待核 | `list_locations`, `list_virtual_machines`, `get_virtual_machine` |
| [ClickHouse](../../../../skills/mcp-tools/connectors/providers/clickhouse.json) | 待验证 | DB | 4 / 0 / 1 / 0 | Driver | 探测 | 待核 | `ping`, `list_tables`, `describe_table`, `read_rows` |
| [Elasticsearch](../../../../skills/mcp-tools/connectors/providers/elasticsearch.json) | 待验证 | DB | 4 / 0 / 1 / 0 | Driver | 探测 | 待核 | `ping`, `list_indices`, `search_documents`, `get_document` |
| [Google Cloud Compute](../../../../skills/mcp-tools/connectors/providers/google-cloud.json) | 待验证 | Cloud | 3 / 0 / 0 / 0 | Driver | 探测 | 待核 | `list_zones`, `list_instances`, `get_instance` |
| [华为云 ECS](../../../../skills/mcp-tools/connectors/providers/huawei-cloud.json) | 待验证 | Cloud | 3 / 0 / 0 / 0 | Driver | 探测 | 待核 | `get_api_versions`, `list_servers`, `get_server` |
| [PostgreSQL](../../../../skills/mcp-tools/connectors/providers/postgres.json) | 待验证 | DB | 4 / 0 / 2 / 0 | Driver | 探测 | 待核 | `list_tables`, `describe_table`, `read_rows`, `query_sql` |
| [Redis](../../../../skills/mcp-tools/connectors/providers/redis.json) | 待验证 | DB | 4 / 0 / 2 / 0 | Driver | 探测 | 待核 | `ping`, `scan_keys`, `get_type`, `get_value` |
| [S3 / MinIO 对象存储](../../../../skills/mcp-tools/connectors/providers/s3.json) | 待验证 | Special | 3 / 0 / 1 / 0 | Driver | **配置** | 未测 | `list_buckets`, `list_objects`, `get_object` |
| [SQLite](../../../../skills/mcp-tools/connectors/providers/sqlite.json) | 待验证 | DB | 4 / 0 / 2 / 0 | Driver | 探测 | 待核 | `list_tables`, `describe_table`, `read_rows`, `query_sql` |
| [腾讯云 CVM](../../../../skills/mcp-tools/connectors/providers/tencent-cloud.json) | 待验证 | Cloud | 3 / 0 / 0 / 0 | Driver | 探测 | 待核 | `describe_regions`, `describe_instances`, `describe_images` |
| [腾讯会议](../../../../skills/mcp-tools/connectors/providers/tencent-meeting.json) | 待验证 | Special | 2 / 0 / 1 / 0 | Driver | **配置** | 未测 | `get_user_info`, `list_user_meetings` |
| [火山引擎 ECS](../../../../skills/mcp-tools/connectors/providers/volcengine-ecs.json) | 待验证 | Cloud | 3 / 0 / 0 / 0 | Driver | 探测 | 待核 | `describe_instances`, `describe_images`, `describe_instance_types` |
| [Dropbox](../../../../skills/mcp-tools/connectors/providers/dropbox.json) | 待验证 | HTTP | 2 / 1 / 1 / 0 | POST | 探测 | 未测 | `list_folder`, `list_folder_continue` |
| [Google Analytics 4](../../../../skills/mcp-tools/connectors/providers/ga4.json) | 待验证 | HTTP | 2 / 0 / 0 / 0 | POST | **配置** | 未测 | `get_metadata`, `run_report` |
| [Google Ads](../../../../skills/mcp-tools/connectors/providers/google-ads.json) | 待验证 | HTTP | 2 / 0 / 0 / 0 | POST | **配置** | 未测 | `list_accessible_customers`, `search_stream` |
| [Notion](../../../../skills/mcp-tools/connectors/providers/notion.json) | 待验证 | HTTP | 4 / 0 / 1 / 0 | POST | **配置** | 未测 | `search_workspace`, `query_data_source`, `get_database`, `get_page` |
| [Airtable](../../../../skills/mcp-tools/connectors/providers/airtable.json) | 待验证 | HTTP | 3 / 0 / 1 / 0 | Project | **配置** | 未测 | `list_bases`, `get_base_schema`, `list_records` |
| [Asana](../../../../skills/mcp-tools/connectors/providers/asana.json) | 待验证 | HTTP | 2 / 1 / 1 / 0 | Project | 探测 | 未测 | `list_workspaces`, `list_tasks` |
| [Canva](../../../../skills/mcp-tools/connectors/providers/canva.json) | 待验证 | HTTP | 2 / 1 / 0 / 0 | Project | 探测 | 未测 | `list_designs`, `get_design` |
| [ClickUp](../../../../skills/mcp-tools/connectors/providers/clickup.json) | 待验证 | HTTP | 2 / 1 / 1 / 0 | Project | 探测 | 未测 | `list_workspaces`, `list_tasks` |
| [Confluence Cloud](../../../../skills/mcp-tools/connectors/providers/confluence.json) | 待验证 | HTTP | 2 / 1 / 1 / 0 | Project | 探测 | 未测 | `list_spaces`, `search_content_cql` |
| [Discord](../../../../skills/mcp-tools/connectors/providers/discord.json) | 待验证 | HTTP | 2 / 1 / 1 / 0 | Project | 探测 | 未测 | `list_guild_channels`, `list_channel_messages` |
| [Excel Online](../../../../skills/mcp-tools/connectors/providers/excel-online.json) | 待验证 | HTTP | 2 / 0 / 1 / 0 | Project | 探测 | 未测 | `list_worksheets`, `get_used_range` |
| [Figma](../../../../skills/mcp-tools/connectors/providers/figma.json) | 待验证 | HTTP | 2 / 1 / 1 / 0 | Project | 探测 | 未测 | `get_file`, `list_project_files` |
| [GitHub](../../../../skills/mcp-tools/connectors/providers/github.json) | 待验证 | HTTP | 2 / 1 / 1 / 0 | Project | 探测 | 未测 | `get_repository`, `list_repository_issues` |
| [GitLab](../../../../skills/mcp-tools/connectors/providers/gitlab.json) | 待验证 | HTTP | 3 / 0 / 1 / 0 | Project | **配置** | 未测 | `list_projects`, `get_project`, `list_project_issues` |
| [Google Calendar](../../../../skills/mcp-tools/connectors/providers/google-calendar.json) | 待验证 | HTTP | 2 / 0 / 1 / 0 | Project | **配置** | 未测 | `list_calendars`, `list_events` |
| [Google Meet](../../../../skills/mcp-tools/connectors/providers/google-meet.json) | 待验证 | HTTP | 1 / 0 / 1 / 0 | Project | **配置** | 未测 | `get_space` |
| [Google Sheets](../../../../skills/mcp-tools/connectors/providers/google-sheets.json) | 待验证 | HTTP | 2 / 0 / 1 / 0 | Project | **配置** | 未测 | `get_spreadsheet`, `get_values` |
| [Intercom](../../../../skills/mcp-tools/connectors/providers/intercom.json) | 待验证 | HTTP | 2 / 1 / 1 / 0 | Project | 探测 | 未测 | `list_contacts`, `list_conversations` |
| [Mailchimp](../../../../skills/mcp-tools/connectors/providers/mailchimp.json) | 待验证 | HTTP | 1 / 1 / 1 / 0 | Project | 探测 | 未测 | `list_audiences` |
| [Microsoft Teams](../../../../skills/mcp-tools/connectors/providers/microsoft-teams.json) | 待验证 | HTTP | 3 / 0 / 1 / 0 | Project | 探测 | 未测 | `list_joined_teams`, `list_team_channels`, `list_channel_messages` |
| [Miro](../../../../skills/mcp-tools/connectors/providers/miro.json) | 待验证 | HTTP | 3 / 0 / 1 / 0 | Project | **配置** | 未测 | `list_boards`, `get_board`, `list_board_items` |
| [OneDrive](../../../../skills/mcp-tools/connectors/providers/onedrive.json) | 待验证 | HTTP | 3 / 0 / 1 / 0 | Project | 探测 | 未测 | `get_drive`, `list_children`, `get_item` |
| [Outlook Mail](../../../../skills/mcp-tools/connectors/providers/outlook.json) | 待验证 | HTTP | 3 / 0 / 1 / 0 | Project | 探测 | 未测 | `list_mail_folders`, `list_messages`, `get_message` |
| [SharePoint Online](../../../../skills/mcp-tools/connectors/providers/sharepoint.json) | 待验证 | HTTP | 3 / 0 / 0 / 0 | Project | 探测 | 未测 | `search_sites`, `list_site_drives`, `list_drive_root_children` |
| [Slack](../../../../skills/mcp-tools/connectors/providers/slack.json) | 待验证 | HTTP | 3 / 1 / 1 / 0 | Project | 探测 | 未测 | `conversations_list`, `users_list`, `conversations_history` |
| [Stripe](../../../../skills/mcp-tools/connectors/providers/stripe.json) | 待验证 | HTTP | 2 / 1 / 1 / 0 | Project | 探测 | 未测 | `get_balance`, `list_customers` |
| [语雀](../../../../skills/mcp-tools/connectors/providers/yuque.json) | 待验证 | HTTP | 2 / 1 / 1 / 0 | Project | 探测 | 未测 | `list_user_repos`, `list_repo_docs` |
| [Zendesk](../../../../skills/mcp-tools/connectors/providers/zendesk.json) | 待验证 | HTTP | 2 / 1 / 1 / 0 | Project | 探测 | 未测 | `list_tickets`, `get_ticket` |
| [Zoho CRM](../../../../skills/mcp-tools/connectors/providers/zoho-crm.json) | 待验证 | HTTP | 1 / 1 / 1 / 0 | Project | 探测 | 未测 | `list_records` |
| [Zoom](../../../../skills/mcp-tools/connectors/providers/zoom.json) | 待验证 | HTTP | 2 / 1 / 1 / 0 | Project | 探测 | 未测 | `list_meetings`, `get_meeting` |
