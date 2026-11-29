/**
 * Builds the supplies message from printer state. Levels are percentages, or null
 * when the printer does not know them (IPP uses negative values for that).
 * @param {{ state: string, acceptingJobs: boolean, stateReasons: string[], markers: Array<{ name: string, level: number | null, color: string | null, type: string | null }> }} printer
 * @returns {{ type: "supplies", printer: object, markers: object[] }}
 */
export function suppliesMessage(printer) {
  return {
    type: "supplies",
    printer: {
      state: printer.state,
      acceptingJobs: printer.acceptingJobs,
      stateReasons: printer.stateReasons.slice(0, 20),
    },
    markers: printer.markers.slice(0, 16).map((m) => ({
      name: m.name.slice(0, 80),
      level: m.level === null ? null : Math.max(0, Math.min(100, Math.round(m.level))),
      color: m.color ? m.color.slice(0, 16) : null,
      type: m.type ? m.type.slice(0, 32) : null,
    })),
  };
}
