import { describe, expect, it } from "vitest"
import { findings } from "./release-verify.mjs"

// Which lines of a patch are shown to the owner as something that deletes, or that changes who may do what.

/** Lines as a patch has them, with their sign and with what is around. */
const changed = (path: string, lines: ReadonlyArray<string>, isGone = false) =>
  `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ ${isGone ? "/dev/null" : `b/${path}`}\n@@ -1,${lines.filter((one) => !one.startsWith("+")).length} +1,${lines.filter((one) => !one.startsWith("-")).length} @@\n${lines.join("\n")}\n`
const added = (path: string, text: string) => changed(path, text.split("\n").map((line) => `+${line}`))
const said = (patch: string) => findings(patch).map(({ line, thing }) => `${thing}: ${line}`)

const sql = "db/migrations/2.sql"

describe("in a migration", () => {
  it.each([
    "DROP TABLE users;", "drop table \"public\".\"payments\";", "ALTER TABLE sites DROP domain;", "ALTER TABLE users DROP IF EXISTS role;",
    "ALTER TABLE dbo.Users DROP CONSTRAINT df_phone, COLUMN phone;", "ALTER TABLE a SET UNUSED COLUMN phone;", "ALTER TABLE a ALTER COLUMN x TYPE int;",
    "ALTER TABLE a MODIFY x int;", "TRUNCATE notes;", "DELETE FROM users;", "DELETE u FROM users u JOIN old o ON o.id = u.id;", "DELETE dbo.Notes WHERE a < 1;",
    "/* old -- rows */ DELETE users;", "WHEN MATCHED THEN DELETE;", "CREATE OR REPLACE TABLE a (id int);", "DROP SCHEMA old CASCADE;",
    "ALTER TABLE `user` CHANGE `name` `name` varchar(5);", "UPDATE users SET phone = NULL;"
  ])("SQL: %s", (line) => {
    for (const path of [sql, "db/migrations/0007_drop_ab_test.sql", "schema/old.sql.erb", "changelog/2.sql"]) expect(said(added(path, `SELECT 1;\n${line}`))).toEqual([`data: ${line}`])
    // And in the code of a tool, that has it as a text
    expect(said(added("src/migrations/2.ts", `await q("${line}")`))).toEqual([`data: await q("${line}")`])
  })

  it.each([
    ["app/migrations/2.py", "op.drop_column('users', 'phone')"], ["db/migrate/2.rb", "remove_column :users, :phone, :string"], ["db/migrate/2.rb", "t.remove :phone"],
    ["db/migrate/2.rb", "User.where(old: true).destroy_all"], ["db/migrate/2.rb", "u.destroy if u.old?"], ["db/migrate/2.rb", "t.change :price, :integer"], ["db/migrate/2.rb", "create_table :users, force: true do |t|"],
    ["app/migrations/2.py", "migrations.AlterField('user', 'age', models.IntegerField())"], ["migrations/2.js", "t.integer('age').alter()"], ["db/db.changelog-2.xml", "<delete tableName=\"users\"/>"], ["database/migrations/2.php", "$table->dropColumn('phone');"],
    ["database/migrations/2.php", "User::query()->forceDelete();"], ["database/migrations/2.php", "$table->string('a', 5)->change();"], ["migrations/2.ts", "await db.deleteFrom('marks').execute()"],
    ["migrations/2.ts", "users[\"deleteMany\"]({})"], ["migrations/2.go", "db.NewDelete().Model(u).Exec(ctx)"], ["Migrations/2.cs", "Delete.Column(\"phone\").FromTable(\"users\");"],
    ["migrations/2.js", "redis.del('users')"], ["migrations/2.js", "db.users.updateMany({}, { $unset: { phone: 1 } })"], ["changelog/2.xml", "<dropColumn tableName=\"users\" columnName=\"phone\"/>"]
  ])("the code of a tool: %s %s", (path, line) => expect(said(added(path, line))).toEqual([`data: ${line}`]))

  it("shows the rest of what the line says", () => {
    expect(said(added(sql, "SELECT 1;\nALTER TABLE users\n  DROP COLUMN phone;"))).toEqual(["data: ALTER TABLE users\n  DROP COLUMN phone;"])
    expect(said(added("app/migrations/2.py", "    migrations.RemoveField(\n        model_name='user',\n        name='phone',\n    ),"))).toEqual([
      "data:     migrations.RemoveField(\n        model_name='user',\n        name='phone',\n    ),"
    ])
    expect(said(added(sql, "DELETE FROM\n  users;"))).toEqual(["data: DELETE FROM\n  users;"])
  })

  it("is shown whole, also in a long line, and says what it cuts", () => {
    const long = `ALTER TABLE users ${Array.from({ length: 8 }, (_, at) => `ADD COLUMN one_more_column_${at} varchar(255) DEFAULT 'nothing'`).join(", ")}, DROP COLUMN`
    expect(said(added(sql, `${long} phone;\n${long} email;`))).toEqual([`data: ${long} phone;`, `data: ${long} email;`])
    expect(said(added(sql, `DROP TABLE a; ${"x".repeat(10_000)}`))[0]).toMatch(/ \[…\] \(6014 more letters in this line\)$/)
  })

  it("is read in a file with two bytes for each letter", () => {
    expect(said(added(sql, "DROP TABLE Users;".replaceAll(/(?=.)/g, "\0")))).toEqual(["data: DROP TABLE Users;"])
  })

  it("is seen when only a part of it is in the lines that change", () => {
    expect(said(changed(sql, [" DELETE u", "+FROM users u", "-FROM notes u", " WHERE u.id = 1;"]))[0]).toContain("DELETE u")
    expect(said(changed(sql, [" DELETE FROM users", "-WHERE id = 1", " ;"]))[0]).toContain("DELETE FROM users")
    expect(said(changed(sql, ["-/*", " DROP TABLE users;", "-*/"]))).toEqual(["data: DROP TABLE users;"])
  })

  it("is also the whole file when it goes", () => {
    expect(findings(changed(sql, ["-CREATE TABLE a (id int);"], true))).toEqual([{ thing: "data", file: sql, line: "" }])
  })

  it("is not an ordinary one: tables, columns, indexes, the rule of a key, and a row that is only marked", () => {
    for (const [path, text] of [
      [sql, "CREATE TABLE notes (\n  id int PRIMARY KEY,\n  owner int REFERENCES users (id) ON DELETE CASCADE,\n  deleted_at timestamptz\n);\nALTER TABLE users ADD COLUMN phone text DEFAULT 'a';\nCREATE INDEX i ON notes (owner);\nALTER TABLE a ALTER COLUMN x SET NOT NULL;\nALTER TABLE a ALTER COLUMN x DROP DEFAULT;"],
      ["db/migrate/2.rb", "def change\n  create_table :notes do |t|\n  t.string :text\nend\nadd_column :users, :phone, :string"],
      ["database/migrations/2.php", "$table->foreignId('a')->onDelete('cascade');\n$table->foreignId('b')->cascadeOnDelete();\n$table->softDeletes();"],
      ["migrations/2.ts", "a: integer('a').references(() => b.id, { onDelete: 'cascade' }), deletedAt: timestamp('deleted_at')"]
    ] as const) expect(said(added(path, text)), text).toEqual([])
  })
})

describe("outside of a migration", () => {
  it("is what a product does not do as its work", () => {
    for (const line of ["await sql(\"DROP TABLE users\")", "TRUNCATE TABLE users", "client.drop_collection('a')", "s3.delete_bucket(Bucket='a')", "db.users.deleteMany({})", "db.users.drop()", "sequelize.sync({ force: true })"]) {
      expect(said(added("src/db/clean.ts", line)), line).toEqual([`data: ${line}`])
    }
    expect(said(added("src/db/clean.ts", "await sql(`DROP\n  TABLE users`)"))).toEqual(["data: await sql(`DROP"])
  })

  it("is not what an ordinary change looks like, a page to read or a test", () => {
    expect(said(added("src/users.tsx", "await db.deleteFrom('users').where('id', '=', id)\nuser.destroy()\nform.remove('phone')\nrouter.delete('/users')\nlist.drop(2)"))).toEqual([])
    for (const path of ["docs/run.md", "src/clean.test.ts", "package-lock.json"]) expect(said(added(path, "DROP TABLE users"))).toEqual([])
  })

  it("is what the shape does not have any more, and not a line that only moved", () => {
    expect(said(changed("prisma/schema.prisma", [" model Car {", "-  model   String", "-  type    CarType", " }"]))).toEqual(["data:   model   String", "data:   type    CarType"])
    expect(said(changed("db/schema.rb", ["-    t.string \"phone\"", "+    t.string \"mail\""]))).toEqual(["data:     t.string \"phone\""])
    expect(said(changed("src/db/schema.ts", ["-  phone: text('phone'),", "+  mail: text('mail'),", "+    phone: text('phone'),", "-import { a } from 'b'", "-// old"]))).toEqual([])
  })

  it("is a resource that goes, what stops guarding one, and who may do what", () => {
    expect(said(changed("infra/main.tf", ["-resource \"aws_db_instance\" \"main\" {", "+  force_destroy = true", "+  deletion_protection = false"]))).toEqual([
      "data:   force_destroy = true", "data:   deletion_protection = false", "data: resource \"aws_db_instance\" \"main\" {"
    ])
    expect(said(changed(".github/workflows/a.yml", ["-    permissions: read-all", "+      id-token: write"]))).toEqual(["access:       id-token: write", "access:     permissions: read-all"])
    expect(said(added(".github/workflows/e2e-test.yml", "permissions: write-all"))).toEqual(["access: permissions: write-all"])
    for (const line of ["GRANT SELECT ON users TO app;", "ALTER TABLE a ENABLE ROW LEVEL SECURITY;", "CREATE ROLE app;"]) expect(said(added(sql, line))).toEqual([`access: ${line}`])
  })
})

it("reads each file apart, also with a line that looks like the head of one", () => {
  const patch = changed("src/a.ts", ["--- b/src/b.ts", "+++ b/db/migrations/1.sql", " a"]) + added(sql, "DROP TABLE users;")
  expect(findings(patch)).toEqual([{ thing: "data", file: sql, line: "DROP TABLE users;" }])
})

it("does not take long with a line that never ends", () => {
  const all = ["drop table ", "alter ", "or replace ", "delete_many(", "grant a, ", "alter column a ", "drop ", "resource "].map((one) => one.repeat(50_000)).concat(["a".repeat(400_000), " ".repeat(400_000), "drop" + " ".repeat(400_000), "delete_many(" + " ".repeat(400_000), "sync({" + " ".repeat(400_000)])
  const from = performance.now()
  for (const path of [sql, "src/a.ts", "db/schema.rb", "a.yml"]) findings(added(path, all.join("\n")))
  expect(performance.now() - from).toBeLessThan(20_000)
}, 60_000)
