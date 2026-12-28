import { ChangeName, Port, ProjectName, Text, Time } from "../ids.ts"
import { ServeSide } from "./serve.ts"
import { table, words } from "./table.ts"

/** A port of a server that is open here, for the product of a change that runs there. */
export const forwardTable = table(
  "forward",
  { host: Text, project: ProjectName, change: ChangeName, side: ServeSide, remote_port: Port, local_port: Port, at: Time },
  `create table forward (
    host text not null,
    project text not null,
    change text not null,
    side text not null check (side in (${words(ServeSide)})),
    remote_port integer not null,
    local_port integer not null unique,
    at text not null,
    primary key (project, change, side)
  ) strict`
)
export type ForwardRow = typeof forwardTable.row.Type
