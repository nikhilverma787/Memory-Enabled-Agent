#!/usr/bin/env bash
set -e

BASE_URL="http://localhost:3000"
TS=$(date +%s)
TEST_EMAIL="curl_tester_${TS}@example.com"
TEST_PASS="P@ssw0rd12345!"
TEST_NAME="Curl Tester"

echo "=================================================="
echo "RUNNING FULL CURL API VERIFICATION SUITE"
echo "Target: $BASE_URL/api/v1"
echo "Timestamp: $TS"
echo "=================================================="

# 1. HEALTH
echo -e "\n--> [1/22] Testing GET /api/v1/health"
HEALTH_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X GET "$BASE_URL/api/v1/health")
STATUS=$(echo "$HEALTH_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$HEALTH_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 2. SIGNUP
echo -e "\n--> [2/22] Testing POST /api/v1/auth/signup"
SIGNUP_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$BASE_URL/api/v1/auth/signup?mode=token" \
  -H "Content-Type: application/json" \
  -d "{\"email\":\"$TEST_EMAIL\",\"password\":\"$TEST_PASS\",\"displayName\":\"$TEST_NAME\"}")
STATUS=$(echo "$SIGNUP_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$SIGNUP_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 201 ]; then echo "FAILED"; exit 1; fi

TOKEN=$(echo "$BODY" | python3 -c "import sys, json; print(json.load(sys.stdin)['accessToken'])")
USER_ID=$(echo "$BODY" | python3 -c "import sys, json; print(json.load(sys.stdin)['user']['id'])")
echo "Captured Token: ${TOKEN:0:20}... | User ID: $USER_ID"

# 3. LOGIN
echo -e "\n--> [3/22] Testing POST /api/v1/auth/login"
LOGIN_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$BASE_URL/api/v1/auth/login?mode=token" \
  -H "Content-Type: application/json" \
  -d "{\"email\":\"$TEST_EMAIL\",\"password\":\"$TEST_PASS\"}")
STATUS=$(echo "$LOGIN_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$LOGIN_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 4. RESET PASSWORD
echo -e "\n--> [4/22] Testing POST /api/v1/auth/reset-password"
RESET_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$BASE_URL/api/v1/auth/reset-password" \
  -H "Content-Type: application/json" \
  -d "{\"email\":\"$TEST_EMAIL\"}")
STATUS=$(echo "$RESET_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$RESET_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 5. GET /api/v1/auth/me
echo -e "\n--> [5/22] Testing GET /api/v1/auth/me"
ME_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X GET "$BASE_URL/api/v1/auth/me" \
  -H "Authorization: Bearer $TOKEN")
STATUS=$(echo "$ME_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$ME_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 6. CREATE SESSION
echo -e "\n--> [6/22] Testing POST /api/v1/sessions"
CREATE_SESS_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$BASE_URL/api/v1/sessions" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"title\":\"Curl Test Session\"}")
STATUS=$(echo "$CREATE_SESS_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$CREATE_SESS_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 201 ]; then echo "FAILED"; exit 1; fi
SESSION_ID=$(echo "$BODY" | python3 -c "import sys, json; print(json.load(sys.stdin)['session']['id'])")
echo "Created Session ID: $SESSION_ID"

# 7. LIST SESSIONS
echo -e "\n--> [7/22] Testing GET /api/v1/sessions"
LIST_SESS_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X GET "$BASE_URL/api/v1/sessions?limit=10" \
  -H "Authorization: Bearer $TOKEN")
STATUS=$(echo "$LIST_SESS_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$LIST_SESS_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 8. GET SESSION BY ID
echo -e "\n--> [8/22] Testing GET /api/v1/sessions/$SESSION_ID"
GET_SESS_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X GET "$BASE_URL/api/v1/sessions/$SESSION_ID" \
  -H "Authorization: Bearer $TOKEN")
STATUS=$(echo "$GET_SESS_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$GET_SESS_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 9. PATCH SESSION (RENAME)
echo -e "\n--> [9/22] Testing PATCH /api/v1/sessions/$SESSION_ID"
PATCH_SESS_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X PATCH "$BASE_URL/api/v1/sessions/$SESSION_ID" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"title\":\"Renamed Curl Session\"}")
STATUS=$(echo "$PATCH_SESS_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$PATCH_SESS_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 10. CHAT (POST /api/v1/chat)
echo -e "\n--> [10/22] Testing POST /api/v1/chat"
CHAT_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$BASE_URL/api/v1/chat" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"sessionId\":\"$SESSION_ID\",\"message\":\"Hello from the curl verification suite! Please reply with 'Hello verified'.\"}")
STATUS=$(echo "$CHAT_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$CHAT_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 11. GET SESSION MESSAGES (WITH PAGINATION)
echo -e "\n--> [11/22] Testing GET /api/v1/sessions/$SESSION_ID/messages?limit=20&offset=0&order=asc"
GET_MSGS_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X GET "$BASE_URL/api/v1/sessions/$SESSION_ID/messages?limit=20&offset=0&order=asc" \
  -H "Authorization: Bearer $TOKEN")
STATUS=$(echo "$GET_MSGS_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$GET_MSGS_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 12. CHAT CONTEXT INSPECTION
echo -e "\n--> [12/22] Testing POST /api/v1/chat/context"
CONTEXT_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$BASE_URL/api/v1/chat/context" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"sessionId\":\"$SESSION_ID\",\"message\":\"Tell me about my previous message\"}")
STATUS=$(echo "$CONTEXT_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$CONTEXT_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 13. POST /api/v1/history/search
echo -e "\n--> [13/22] Testing POST /api/v1/history/search"
SEARCH_POST_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$BASE_URL/api/v1/history/search" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"query\":\"verification suite\",\"limit\":5}")
STATUS=$(echo "$SEARCH_POST_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$SEARCH_POST_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 14. GET /api/v1/history/search
echo -e "\n--> [14/22] Testing GET /api/v1/history/search"
SEARCH_GET_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X GET "$BASE_URL/api/v1/history/search?query=verification&limit=3" \
  -H "Authorization: Bearer $TOKEN")
STATUS=$(echo "$SEARCH_GET_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$SEARCH_GET_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 15. CREATE MEMORY
echo -e "\n--> [15/22] Testing POST /api/v1/memories"
CREATE_MEM_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$BASE_URL/api/v1/memories" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"category\":\"global\",\"key\":\"preferred_language\",\"content\":\"User prefers TypeScript and Node.js\"}")
STATUS=$(echo "$CREATE_MEM_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$CREATE_MEM_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 201 ]; then echo "FAILED"; exit 1; fi
MEMORY_ID=$(echo "$BODY" | python3 -c "import sys, json; print(json.load(sys.stdin)['memory']['id'])")
echo "Created Memory ID: $MEMORY_ID"

# 16. LIST MEMORIES
echo -e "\n--> [16/22] Testing GET /api/v1/memories"
LIST_MEM_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X GET "$BASE_URL/api/v1/memories?status=active" \
  -H "Authorization: Bearer $TOKEN")
STATUS=$(echo "$LIST_MEM_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$LIST_MEM_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 17. PATCH MEMORY (SUPERSEDE)
echo -e "\n--> [17/22] Testing PATCH /api/v1/memories/$MEMORY_ID?supersede=true"
PATCH_MEM_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X PATCH "$BASE_URL/api/v1/memories/$MEMORY_ID?supersede=true" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"content\":\"User strictly prefers TypeScript and PostgreSQL\",\"confidence\":0.95}")
STATUS=$(echo "$PATCH_MEM_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$PATCH_MEM_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi
NEW_MEMORY_ID=$(echo "$BODY" | python3 -c "import sys, json; print(json.load(sys.stdin)['memory']['id'])")
echo "Superseded New Memory ID: $NEW_MEMORY_ID"

# 18. DELETE MEMORY
echo -e "\n--> [18/22] Testing DELETE /api/v1/memories/$NEW_MEMORY_ID"
DEL_MEM_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X DELETE "$BASE_URL/api/v1/memories/$NEW_MEMORY_ID" \
  -H "Authorization: Bearer $TOKEN")
STATUS=$(echo "$DEL_MEM_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$DEL_MEM_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 19. MCP INITIALIZE
echo -e "\n--> [19/22] Testing POST /api/v1/mcp (initialize)"
MCP_INIT_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$BASE_URL/api/v1/mcp" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{}}")
STATUS=$(echo "$MCP_INIT_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$MCP_INIT_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 20. MCP TOOLS/LIST
echo -e "\n--> [20/24] Testing POST /api/v1/mcp (tools/list)"
MCP_TOOLS_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$BASE_URL/api/v1/mcp" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\",\"params\":{}}")
STATUS=$(echo "$MCP_TOOLS_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$MCP_TOOLS_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 21. MCP TOOLS/CALL (search_conversation_history)
echo -e "\n--> [21/24] Testing POST /api/v1/mcp (tools/call search_conversation_history)"
MCP_CALL1_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$BASE_URL/api/v1/mcp" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"search_conversation_history\",\"arguments\":{\"query\":\"verification suite\"}}}")
STATUS=$(echo "$MCP_CALL1_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$MCP_CALL1_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 22. MCP TOOLS/CALL (manage_memory list)
echo -e "\n--> [22/24] Testing POST /api/v1/mcp (tools/call manage_memory list)"
MCP_CALL2_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$BASE_URL/api/v1/mcp" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"tools/call\",\"params\":{\"name\":\"manage_memory\",\"arguments\":{\"action\":\"list\"}}}")
STATUS=$(echo "$MCP_CALL2_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$MCP_CALL2_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 23. DELETE SESSION
echo -e "\n--> [23/24] Testing DELETE /api/v1/sessions/$SESSION_ID"
DEL_SESS_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X DELETE "$BASE_URL/api/v1/sessions/$SESSION_ID" \
  -H "Authorization: Bearer $TOKEN")
STATUS=$(echo "$DEL_SESS_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$DEL_SESS_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

# 24. LOGOUT
echo -e "\n--> [24/24] Testing POST /api/v1/auth/logout"
LOGOUT_RES=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "$BASE_URL/api/v1/auth/logout" \
  -H "Authorization: Bearer $TOKEN")
STATUS=$(echo "$LOGOUT_RES" | grep "HTTP_STATUS" | cut -d':' -f2)
BODY=$(echo "$LOGOUT_RES" | grep -v "HTTP_STATUS")
echo "Status: $STATUS"
echo "Body: $BODY"
if [ "$STATUS" -ne 200 ]; then echo "FAILED"; exit 1; fi

echo -e "\n=================================================="
echo "ALL 24 API OPERATIONS VERIFIED SUCCESSFULLY WITH 200/201 OK!"
echo "=================================================="
