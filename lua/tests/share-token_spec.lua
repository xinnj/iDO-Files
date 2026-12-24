-- Tests for share-token.lua -- specifically update().
--
-- Run with:
--   LUA_PATH="./lua/?.lua;./lua/?/init.lua;./lua/tests/?.lua;" busted lua/tests/share-token_spec.lua
--
-- share-token.lua talks to Redis through redis_conn, sends JSON through
-- cjson.safe, and reads the user from X-USER headers. The whole module is
-- driven here over an in-memory Redis, so the assertions are on the stored
-- records and on the TTLs handed to setex/expire -- which is what the feature
-- actually changes.

local ngx_mock = require("mock_ngx")
_G.ngx = ngx_mock

ngx_mock.HTTP_UNAUTHORIZED = 401
ngx_mock.say = function(val) ngx_mock._last_say = val end
ngx_mock.exit = function(code) ngx_mock.status = code; ngx_mock._exited = true end
ngx_mock.log = function() end

-- A controllable clock. share-token.lua calls ngx.time() for created_at and
-- expires_at, and checks it against the stored fields, so tests advance it.
local now = 1000000
ngx_mock.time = function() return now end

-- In-memory Redis: string values with TTLs, enough of the resty.redis surface
-- for share-token.lua (get/setex/expire/del). Keys are stored as
-- { value = ..., ttl = ... }, so tests can assert TTLs directly.
local store = {}
local function make_red()
    local red = {}
    function red:get(k)
        if store[k] then return store[k].value end
        return ngx.null
    end
    function red:setex(k, ttl, v)
        store[k] = { value = v, ttl = ttl }
        return "OK"
    end
    function red:expire(k, ttl)
        if store[k] then store[k].ttl = ttl; return 1 end
        return 0
    end
    function red:del(k)
        store[k] = nil
        return 1
    end
    return red
end

local mock_red = make_red()
ngx_mock.null = { type = "null" }

package.loaded["resty.string"] = {
    to_hex = function(s)
        local out = {}
        for i = 1, #s do out[i] = string.format("%02x", s:byte(i)) end
        return table.concat(out)
    end,
}

package.loaded["random"] = {
    bytes = function(n) return string.rep("a", n) end,
    token = function(n) return string.rep("t", n) end,
}

package.loaded["authorize"] = {
    checkAuthorize = function() return true end,
}
package.loaded["keycloak"] = {
    get_user_groups = function() return {} end,
    get_username_from_userid = function() return "someone" end,
}
package.loaded["redis_conn"] = {
    get_conn = function() return mock_red end,
    close = function() end,
}

local headers = {}
local body = nil
ngx_mock.req.get_headers = function() return headers end
ngx_mock.req.read_body = function() end
ngx_mock.req.get_body_data = function() return body end

local function set_user(userid)
    headers = { ["X-USER"] = userid }
end

local function set_body(t)
    headers = headers or {}
    body = t and require("cjson.safe").encode(t) or nil
end

local function hex(s)
    local out = {}
    for i = 1, #s do out[i] = string.format("%02x", s:byte(i)) end
    return table.concat(out)
end

local PATH = "/download/documents/notes.txt"
local FORWARD_KEY = "share_token:alice:" .. hex(PATH)

local function reset()
    store = {}
    body = nil
    headers = {}
    now = 1000000
    ngx_mock.status = nil
    ngx_mock._exited = false
    ngx_mock._last_say = nil
    package.loaded["share-token"] = nil
end

-- Seed a link in the pre-update shape (no expires_at), the way existing data
-- in Redis looks.
local function seed_link(token, opts)
    opts = opts or {}
    local created_at = opts.created_at or (now - 60)
    local exp_seconds = opts.exp_seconds or 3600
    local link = {
        token = token,
        created_at = created_at,
        exp_seconds = exp_seconds,
    }
    local list = { link }
    local forward = require("cjson.safe").encode(list)
    store[FORWARD_KEY] = { value = forward, ttl = exp_seconds }
    store["share_token_reverse:" .. token] = {
        value = require("cjson.safe").encode({
            token = token,
            userid = opts.userid or "alice",
            path = PATH,
        }),
        ttl = exp_seconds,
    }
end

local function links_of(key)
    local json = require("cjson.safe")
    local v = store[key]
    if not v then return nil end
    return json.decode(v.value)
end

describe("share-token update()", function()
    before_each(reset)

    it("changes exp_seconds and expires_at for the owner, extends both keys", function()
        seed_link("tok1")
        set_user("alice")
        set_body({ token = "tok1", exp = 120 })

        require("share-token").update()

        assert.are.equal(ngx.HTTP_OK, ngx_mock.status)
        local links = links_of(FORWARD_KEY)
        assert.are.equal(1, #links)
        assert.are.equal(120 * 60, links[1].exp_seconds)
        assert.are.equal(now + 120 * 60, links[1].expires_at)
        -- created_at is not moved: changing expiry does not rewrite history
        assert.are.equal(now - 60, links[1].created_at)

        -- forward key TTL = remaining time of the newest link
        assert.are.equal(120 * 60, store[FORWARD_KEY].ttl)
        assert.are.equal(120 * 60, store["share_token_reverse:tok1"].ttl)
    end)

    it("shortens a link and updates the forward key TTL", function()
        seed_link("tok1", { exp_seconds = 3600 })
        set_user("alice")
        set_body({ token = "tok1", exp = 1 })

        require("share-token").update()

        assert.are.equal(ngx.HTTP_OK, ngx_mock.status)
        assert.are.equal(60, links_of(FORWARD_KEY)[1].exp_seconds)
        assert.are.equal(60, store[FORWARD_KEY].ttl)
        assert.are.equal(60, store["share_token_reverse:tok1"].ttl)
    end)

    it("keeps the forward TTL at the latest remaining time when another link is longer", function()
        seed_link("tok1", { exp_seconds = 600 })
        set_user("alice")
        set_body({ token = "tok1", exp = 1 })

        -- add a second, longer link in the new shape
        local links = links_of(FORWARD_KEY)
        local far = now + 7200
        table.insert(links, {
            token = "tok2",
            created_at = now,
            exp_seconds = 7200,
            expires_at = far,
        })
        store[FORWARD_KEY].value = require("cjson.safe").encode(links)
        store["share_token_reverse:tok2"] = {
            value = require("cjson.safe").encode({ token = "tok2", userid = "alice", path = PATH }),
            ttl = 7200,
        }

        require("share-token").update()

        assert.are.equal(ngx.HTTP_OK, ngx_mock.status)
        -- the forward key must live long enough for tok2 to still be listed
        assert.are.equal(7200, store[FORWARD_KEY].ttl)
        -- and tok1's reverse mapping is shortened
        assert.are.equal(60, store["share_token_reverse:tok1"].ttl)
    end)

    it("rejects a non-owner and leaves the record untouched", function()
        seed_link("tok1", { userid = "alice" })
        set_user("bob")
        set_body({ token = "tok1", exp = 120 })

        require("share-token").update()

        assert.are.equal(ngx.HTTP_BAD_REQUEST, ngx_mock.status)
        assert.are.equal(3600, links_of(FORWARD_KEY)[1].exp_seconds)
    end)

    it("rejects an unknown token", function()
        set_user("alice")
        set_body({ token = "nope", exp = 120 })

        require("share-token").update()

        assert.are.equal(ngx.HTTP_BAD_REQUEST, ngx_mock.status)
    end)

    it("rejects a missing user", function()
        seed_link("tok1")
        set_body({ token = "tok1", exp = 120 })

        require("share-token").update()

        assert.are.equal(ngx.HTTP_UNAUTHORIZED, ngx_mock.status)
    end)

    for _, exp in ipairs({ 0, -1, 525601 }) do
        it("rejects out-of-range exp " .. exp, function()
            seed_link("tok1")
            set_user("alice")
            set_body({ token = "tok1", exp = exp })

            require("share-token").update()

            assert.are.equal(ngx.HTTP_BAD_REQUEST, ngx_mock.status)
            assert.are.equal(3600, links_of(FORWARD_KEY)[1].exp_seconds)
        end)
    end

    it("rejects a non-numeric exp", function()
        seed_link("tok1")
        set_user("alice")
        set_body({ token = "tok1", exp = "abc" })

        require("share-token").update()

        assert.are.equal(ngx.HTTP_BAD_REQUEST, ngx_mock.status)
    end)

    it("accepts 1 year exactly", function()
        seed_link("tok1")
        set_user("alice")
        set_body({ token = "tok1", exp = 525600 })

        require("share-token").update()

        assert.are.equal(ngx.HTTP_OK, ngx_mock.status)
        assert.are.equal(525600 * 60, links_of(FORWARD_KEY)[1].exp_seconds)
    end)

    it("reads the legacy created_at + exp_seconds shape when no expires_at exists", function()
        seed_link("tok1", { created_at = now - 600, exp_seconds = 3600 })
        set_user("alice")
        set_body({ token = "tok1", exp = 2 })

        require("share-token").update()

        assert.are.equal(ngx.HTTP_OK, ngx_mock.status)
        local link = links_of(FORWARD_KEY)[1]
        assert.are.equal(120, link.exp_seconds)
        assert.are.equal(now + 120, link.expires_at)
    end)
end)
