import fs from "node:fs";
import path from "node:path";

const collection = {
  info: {
    name: "Conversation AI — Memory-Enabled Conversational Agent API",
    _postman_id: "77aa0000-0000-0000-0000-convai000001",
    description: "Production API Collection for the Memory-Enabled Conversational AI system with pgvector, multi-session context retrieval, and long-term memory lifecycle.",
    schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"
  },
  item: [
    {
      name: "1. Authentication",
      item: [
        {
          name: "1.1 User Sign Up",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200 or 201', function () {",
                  "    pm.expect([200, 201]).to.include(pm.response.code);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "if (jsonData.accessToken || jsonData.sessionToken) {",
                  "    var token = jsonData.accessToken || jsonData.sessionToken;",
                  "    pm.environment.set('access_token', token);",
                  "}",
                  "if (jsonData.user && jsonData.user.id) {",
                  "    pm.environment.set('user_id', jsonData.user.id);",
                  "}"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            method: "POST",
            header: [{ key: "Content-Type", value: "application/json" }],
            body: {
              mode: "raw",
              raw: JSON.stringify({
                email: "dev_agent_user@example.com",
                password: "Password123!",
                displayName: "Dev Agent User"
              }, null, 2)
            },
            url: {
              raw: "{{base_url}}/api/v1/auth/signup",
              host: ["{{base_url}}"],
              path: ["api", "v1", "auth", "signup"]
            }
          }
        },
        {
          name: "1.2 User Login",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Returns access token and user', function () {",
                  "    pm.expect(jsonData).to.have.property('user');",
                  "    var token = jsonData.accessToken || jsonData.sessionToken;",
                  "    pm.expect(token).to.be.a('string');",
                  "    pm.environment.set('access_token', token);",
                  "    pm.environment.set('user_id', jsonData.user.id);",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            method: "POST",
            header: [{ key: "Content-Type", value: "application/json" }],
            body: {
              mode: "raw",
              raw: JSON.stringify({
                email: "dev_agent_user@example.com",
                password: "Password123!"
              }, null, 2)
            },
            url: {
              raw: "{{base_url}}/api/v1/auth/login",
              host: ["{{base_url}}"],
              path: ["api", "v1", "auth", "login"]
            }
          }
        },
        {
          name: "1.3 Get Current User Profile",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('User ID matches authenticated session', function () {",
                  "    pm.expect(jsonData.user.id).to.eql(pm.environment.get('user_id'));",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "GET",
            header: [],
            url: {
              raw: "{{base_url}}/api/v1/auth/me",
              host: ["{{base_url}}"],
              path: ["api", "v1", "auth", "me"]
            }
          }
        },
        {
          name: "1.4 User Logout",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            method: "POST",
            header: [],
            url: {
              raw: "{{base_url}}/api/v1/auth/logout",
              host: ["{{base_url}}"],
              path: ["api", "v1", "auth", "logout"]
            }
          }
        },
        {
          name: "1.5 Request Password Reset",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            method: "POST",
            header: [{ key: "Content-Type", value: "application/json" }],
            body: {
              mode: "raw",
              raw: JSON.stringify({ email: "dev_agent_user@example.com" }, null, 2)
            },
            url: {
              raw: "{{base_url}}/api/v1/auth/reset-password",
              host: ["{{base_url}}"],
              path: ["api", "v1", "auth", "reset-password"]
            }
          }
        }
      ]
    },
    {
      name: "2. Chat Sessions",
      item: [
        {
          name: "2.1 Create Chat Session",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 201', function () {",
                  "    pm.response.to.have.status(201);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Session ID created', function () {",
                  "    pm.expect(jsonData.session.id).to.be.a('string');",
                  "    pm.environment.set('session_id', jsonData.session.id);",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "POST",
            header: [{ key: "Content-Type", value: "application/json" }],
            description: "### Create Session\nCreates a new conversation session for the authenticated user.\n\n| Param | Type | Required? | Details |\n|---|---|:---:|---|\n| `title` | string | *Optional* | Session display title (default: `\"New chat\"`). Will also auto-generate from first user message if left as default. |\n\n> **Tip:** The body is completely optional! You can send `{}` to create a session.",
            body: {
              mode: "raw",
              raw: JSON.stringify({
                title: "PostgreSQL & Vector Search Planning"
              }, null, 2)
            },
            url: {
              raw: "{{base_url}}/api/v1/sessions",
              host: ["{{base_url}}"],
              path: ["api", "v1", "sessions"]
            }
          }
        },
        {
          name: "2.2 List Sessions for User",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Sessions array returned', function () {",
                  "    pm.expect(jsonData.sessions).to.be.an('array');",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "GET",
            header: [],
            url: {
              raw: "{{base_url}}/api/v1/sessions?limit=20&offset=0",
              host: ["{{base_url}}"],
              path: ["api", "v1", "sessions"],
              query: [
                { key: "limit", value: "20" },
                { key: "offset", value: "0" }
              ]
            }
          }
        },
        {
          name: "2.3 Get Session Details",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Matches session ID', function () {",
                  "    pm.expect(jsonData.session.id).to.eql(pm.environment.get('session_id'));",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "GET",
            header: [],
            url: {
              raw: "{{base_url}}/api/v1/sessions/{{session_id}}",
              host: ["{{base_url}}"],
              path: ["api", "v1", "sessions", "{{session_id}}"]
            }
          }
        },
        {
          name: "2.4 Update Session Title & Scope",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Title updated', function () {",
                  "    pm.expect(jsonData.session.title).to.eql('Updated Architecture Session');",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "PATCH",
            header: [{ key: "Content-Type", value: "application/json" }],
            body: {
              mode: "raw",
              raw: JSON.stringify({
                title: "Updated Architecture Session"
              }, null, 2)
            },
            url: {
              raw: "{{base_url}}/api/v1/sessions/{{session_id}}",
              host: ["{{base_url}}"],
              path: ["api", "v1", "sessions", "{{session_id}}"]
            }
          }
        },
        {
          name: "2.5 Delete Session",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "DELETE",
            header: [],
            url: {
              raw: "{{base_url}}/api/v1/sessions/{{session_id}}",
              host: ["{{base_url}}"],
              path: ["api", "v1", "sessions", "{{session_id}}"]
            }
          }
        }
      ]
    },
    {
      name: "3. Chat Messages",
      item: [
        {
          name: "3.1 Execute Chat Turn (Post Message to LLM)",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Assistant responded', function () {",
                  "    pm.expect(jsonData.assistantMessage.content).to.be.a('string');",
                  "    pm.expect(jsonData.assistantMessage.status).to.eql('completed');",
                  "    if (jsonData.agent) {",
                  "        pm.expect(jsonData.agent.steps).to.be.an('array');",
                  "        pm.expect(jsonData.agent.toolsUsed).to.be.an('array');",
                  "    }",
                  "    pm.environment.set('message_id', jsonData.assistantMessage.id);",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "POST",
            header: [{ key: "Content-Type", value: "application/json" }],
            description: "### Execute Chat Turn\nSends a user message to the conversational AI. The server automatically manages message persistence, context synthesis, token budgeting, and vector indexing.\n\n| Param | Type | Required? | Details |\n|---|---|:---:|---|\n| `sessionId` | string (UUID) | **Yes** | ID of the target session. |\n| `message` | string | **Yes** | The user prompt to send to the AI. |",
            body: {
              mode: "raw",
              raw: JSON.stringify({
                sessionId: "{{session_id}}",
                message: "My favorite database is PostgreSQL with pgvector for fast vector search."
              }, null, 2)
            },
            url: {
              raw: "{{base_url}}/api/v1/chat",
              host: ["{{base_url}}"],
              path: ["api", "v1", "chat"]
            }
          }
        },
        {
          name: "3.2 List Messages in Session",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Messages array returned in chronological order', function () {",
                  "    pm.expect(jsonData.messages).to.be.an('array');",
                  "});",
                  "pm.test('Contains pagination metadata', function () {",
                  "    pm.expect(jsonData).to.have.property('pagination');",
                  "    pm.expect(jsonData.pagination.limit).to.be.a('number');",
                  "    pm.expect(jsonData.pagination.offset).to.be.a('number');",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "GET",
            header: [],
            url: {
              raw: "{{base_url}}/api/v1/sessions/{{session_id}}/messages?limit=50&offset=0&order=asc",
              host: ["{{base_url}}"],
              path: ["api", "v1", "sessions", "{{session_id}}", "messages"],
              query: [
                { key: "limit", value: "50", description: "Number of messages per page (1-200)" },
                { key: "offset", value: "0", description: "Number of messages to skip" },
                { key: "order", value: "asc", description: "'asc' (oldest first) or 'desc' (newest first)" }
              ]
            }
          }
        }
      ]
    },
    {
      name: "4. Conversation History",
      item: [
        {
          name: "4.1 Search History - POST",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Excerpts array returned', function () {",
                  "    pm.expect(jsonData.excerpts).to.be.an('array');",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "POST",
            header: [{ key: "Content-Type", value: "application/json" }],
            body: {
              mode: "raw",
              raw: JSON.stringify({
                query: "database with pgvector",
                limit: 3
              }, null, 2)
            },
            url: {
              raw: "{{base_url}}/api/v1/history/search",
              host: ["{{base_url}}"],
              path: ["api", "v1", "history", "search"]
            }
          }
        },
        {
          name: "4.2 Search History - GET",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Excerpts returned', function () {",
                  "    pm.expect(jsonData.excerpts).to.be.an('array');",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "GET",
            header: [],
            url: {
              raw: "{{base_url}}/api/v1/history/search?query=pgvector&limit=3",
              host: ["{{base_url}}"],
              path: ["api", "v1", "history", "search"],
              query: [
                { key: "query", value: "pgvector" },
                { key: "limit", value: "3" }
              ]
            }
          }
        }
      ]
    },
    {
      name: "5. Context Retrieval",
      item: [
        {
          name: "5.1 Inspect Context Construction & Token Budget",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Contains diagnostics and bounded messages', function () {",
                  "    pm.expect(jsonData.messages).to.be.an('array');",
                  "    pm.expect(jsonData.diagnostics).to.be.an('object');",
                  "    pm.expect(jsonData.diagnostics.tokenUsage).to.be.an('object');",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "POST",
            header: [{ key: "Content-Type", value: "application/json" }],
            body: {
              mode: "raw",
              raw: JSON.stringify({
                sessionId: "{{session_id}}",
                message: "Recommend a database architecture for high concurrency."
              }, null, 2)
            },
            url: {
              raw: "{{base_url}}/api/v1/chat/context",
              host: ["{{base_url}}"],
              path: ["api", "v1", "chat", "context"]
            }
          }
        }
      ]
    },
    {
      name: "6. Long-Term Memories",
      item: [
        {
          name: "6.1 Create Active Memory",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 201', function () {",
                  "    pm.response.to.have.status(201);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Memory ID created', function () {",
                  "    pm.expect(jsonData.memory.id).to.be.a('string');",
                  "    pm.environment.set('memory_id', jsonData.memory.id);",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "POST",
            header: [{ key: "Content-Type", value: "application/json" }],
            body: {
              mode: "raw",
              raw: JSON.stringify({
                content: "User prefers TypeScript 5.8+ and strict typing",
                category: "global",
                key: "language_preference"
              }, null, 2)
            },
            url: {
              raw: "{{base_url}}/api/v1/memories",
              host: ["{{base_url}}"],
              path: ["api", "v1", "memories"]
            }
          }
        },
        {
          name: "6.2 List User Memories",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Memories array returned', function () {",
                  "    pm.expect(jsonData.memories).to.be.an('array');",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "GET",
            header: [],
            url: {
              raw: "{{base_url}}/api/v1/memories?status=active",
              host: ["{{base_url}}"],
              path: ["api", "v1", "memories"],
              query: [{ key: "status", value: "active" }]
            }
          }
        },
        {
          name: "6.3 Supersede Memory Atomically",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Memory superseded', function () {",
                  "    pm.expect(jsonData.superseded).to.be.true;",
                  "    pm.expect(jsonData.memory.content).to.contain('Rust');",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "PATCH",
            header: [{ key: "Content-Type", value: "application/json" }],
            body: {
              mode: "raw",
              raw: JSON.stringify({
                content: "User prefers TypeScript and Rust for high-performance backends",
                supersede: true
              }, null, 2)
            },
            url: {
              raw: "{{base_url}}/api/v1/memories/{{memory_id}}",
              host: ["{{base_url}}"],
              path: ["api", "v1", "memories", "{{memory_id}}"]
            }
          }
        },
        {
          name: "6.4 Soft-Delete Memory",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "DELETE",
            header: [],
            url: {
              raw: "{{base_url}}/api/v1/memories/{{memory_id}}",
              host: ["{{base_url}}"],
              path: ["api", "v1", "memories", "{{memory_id}}"]
            }
          }
        }
      ]
    },
    {
      name: "7. Health and Readiness",
      item: [
        {
          name: "7.1 System Health & Service Readiness",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Service is healthy and ready', function () {",
                  "    pm.expect(jsonData.status).to.eql('healthy');",
                  "    pm.expect(jsonData.ready).to.be.true;",
                  "    pm.expect(jsonData.services.database.status).to.eql('connected');",
                  "    pm.expect(jsonData.services.database.pgvector).to.include('ready');",
                  "    pm.expect(jsonData.services.agent.status).to.eql('ready');",
                  "    pm.expect(jsonData.services.agent.toolsCount).to.be.at.least(4);",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            method: "GET",
            header: [],
            url: {
              raw: "{{base_url}}/api/v1/health",
              host: ["{{base_url}}"],
              path: ["api", "v1", "health"]
            }
          }
        }
      ]
    },
    {
      name: "8. Error and Authorization Scenarios",
      item: [
        {
          name: "8.1 Unauthenticated Request (401)",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 401', function () {",
                  "    pm.response.to.have.status(401);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Returns UNAUTHORIZED error code', function () {",
                  "    pm.expect(jsonData.error.code).to.eql('UNAUTHORIZED');",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            method: "GET",
            header: [],
            url: {
              raw: "{{base_url}}/api/v1/sessions",
              host: ["{{base_url}}"],
              path: ["api", "v1", "sessions"]
            }
          }
        },
        {
          name: "8.2 Invalid Bearer Token (401)",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 401', function () {",
                  "    pm.response.to.have.status(401);",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "invalid.expired.signature", type: "string" }]
            },
            method: "GET",
            header: [],
            url: {
              raw: "{{base_url}}/api/v1/auth/me",
              host: ["{{base_url}}"],
              path: ["api", "v1", "auth", "me"]
            }
          }
        },
        {
          name: "8.3 Validation Error on Chat Body (400)",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 400', function () {",
                  "    pm.response.to.have.status(400);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Returns VALIDATION_ERROR code', function () {",
                  "    pm.expect(jsonData.error.code).to.eql('VALIDATION_ERROR');",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "POST",
            header: [{ key: "Content-Type", value: "application/json" }],
            body: {
              mode: "raw",
              raw: JSON.stringify({}, null, 2)
            },
            url: {
              raw: "{{base_url}}/api/v1/chat",
              host: ["{{base_url}}"],
              path: ["api", "v1", "chat"]
            }
          }
        },
        {
          name: "8.4 Inaccessible Session (404)",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 404', function () {",
                  "    pm.response.to.have.status(404);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Session not found error code', function () {",
                  "    pm.expect(jsonData.error.code).to.eql('SESSION_NOT_FOUND');",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "GET",
            header: [],
            url: {
              raw: "{{base_url}}/api/v1/sessions/00000000-0000-0000-0000-000000000000",
              host: ["{{base_url}}"],
              path: ["api", "v1", "sessions", "00000000-0000-0000-0000-000000000000"]
            }
          }
        },
        {
          name: "8.5 Duplicate Memory Key Conflict (409)",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 409', function () {",
                  "    pm.response.to.have.status(409);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Returns MEMORY_KEY_CONFLICT code', function () {",
                  "    pm.expect(jsonData.error.code).to.eql('MEMORY_KEY_CONFLICT');",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "POST",
            header: [{ key: "Content-Type", value: "application/json" }],
            body: {
              mode: "raw",
              raw: JSON.stringify({
                content: "Conflicting memory without supersede flag",
                category: "global",
                key: "language_preference"
              }, null, 2)
            },
            url: {
              raw: "{{base_url}}/api/v1/memories",
              host: ["{{base_url}}"],
              path: ["api", "v1", "memories"]
            }
          }
        }
      ]
    },
    {
      name: "9. Model Context Protocol (MCP)",
      item: [
        {
          name: "9.1 MCP Initialize",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Returns MCP server info', function () {",
                  "    pm.expect(jsonData.result.serverInfo.name).to.eql('conversation-ai-mcp');",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "POST",
            header: [{ key: "Content-Type", value: "application/json" }],
            body: {
              mode: "raw",
              raw: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "initialize",
                params: { protocolVersion: "2024-11-05" }
              }, null, 2)
            },
            url: {
              raw: "{{base_url}}/api/v1/mcp",
              host: ["{{base_url}}"],
              path: ["api", "v1", "mcp"]
            }
          }
        },
        {
          name: "9.2 MCP List Tools",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Tools array contains core capabilities', function () {",
                  "    var names = jsonData.result.tools.map(function(t) { return t.name; });",
                  "    pm.expect(names).to.include('search_conversation_history');",
                  "    pm.expect(names).to.include('get_user_context');",
                  "    pm.expect(names).to.include('manage_memory');",
                  "    pm.expect(names).to.include('list_sessions');",
                  "    pm.expect(names).to.include('calculate');",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "POST",
            header: [{ key: "Content-Type", value: "application/json" }],
            body: {
              mode: "raw",
              raw: JSON.stringify({
                jsonrpc: "2.0",
                id: 2,
                method: "tools/list",
                params: {}
              }, null, 2)
            },
            url: {
              raw: "{{base_url}}/api/v1/mcp",
              host: ["{{base_url}}"],
              path: ["api", "v1", "mcp"]
            }
          }
        },
        {
          name: "9.3 MCP Call Tool (search_conversation_history)",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Content returned from tool', function () {",
                  "    pm.expect(jsonData.result.content).to.be.an('array');",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "POST",
            header: [{ key: "Content-Type", value: "application/json" }],
            body: {
              mode: "raw",
              raw: JSON.stringify({
                jsonrpc: "2.0",
                id: 3,
                method: "tools/call",
                params: {
                  name: "search_conversation_history",
                  arguments: { query: "PostgreSQL pgvector" }
                }
              }, null, 2)
            },
            url: {
              raw: "{{base_url}}/api/v1/mcp",
              host: ["{{base_url}}"],
              path: ["api", "v1", "mcp"]
            }
          }
        },
        {
          name: "9.4 MCP Call Tool (calculate)",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Arithmetic calculation completed safely', function () {",
                  "    pm.expect(jsonData.result.content).to.be.an('array');",
                  "    var text = jsonData.result.content[0].text;",
                  "    pm.expect(text).to.include('630');",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "POST",
            header: [{ key: "Content-Type", value: "application/json" }],
            body: {
              mode: "raw",
              raw: JSON.stringify({
                jsonrpc: "2.0",
                id: 4,
                method: "tools/call",
                params: {
                  name: "calculate",
                  arguments: { expression: "42 * (10 + 5)" }
                }
              }, null, 2)
            },
            url: {
              raw: "{{base_url}}/api/v1/mcp",
              host: ["{{base_url}}"],
              path: ["api", "v1", "mcp"]
            }
          }
        },
        {
          name: "9.5 MCP Call Tool (manage_memory)",
          event: [
            {
              listen: "test",
              script: {
                exec: [
                  "pm.test('Status code is 200', function () {",
                  "    pm.response.to.have.status(200);",
                  "});",
                  "var jsonData = pm.response.json();",
                  "pm.test('Memory tool executed', function () {",
                  "    pm.expect(jsonData.result.content).to.be.an('array');",
                  "});"
                ],
                type: "text/javascript"
              }
            }
          ],
          request: {
            auth: {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }]
            },
            method: "POST",
            header: [{ key: "Content-Type", value: "application/json" }],
            body: {
              mode: "raw",
              raw: JSON.stringify({
                jsonrpc: "2.0",
                id: 5,
                method: "tools/call",
                params: {
                  name: "manage_memory",
                  arguments: { action: "list" }
                }
              }, null, 2)
            },
            url: {
              raw: "{{base_url}}/api/v1/mcp",
              host: ["{{base_url}}"],
              path: ["api", "v1", "mcp"]
            }
          }
        }
      ]
    }
  ]
};

const outputPath = path.join(process.cwd(), "postman", "Conversation_AI.postman_collection.json");
fs.writeFileSync(outputPath, JSON.stringify(collection, null, 2), "utf-8");
console.log(`✅ Generated Postman Collection at ${outputPath}`);
