import React from "react";
import MultiFormatViewer from "src/components/v2/MultiFormatViewer";

/** A logic sig's arguments, given in base64. */
function LogicSigArgs({ args }: { args?: string[] }): JSX.Element | null {
  if (!args?.length) return null;

  return (
    <div className="mt-6">
      <div className="text-muted-foreground mb-2">
        Logic signature arguments
      </div>
      <div className="space-y-2">
        {args.map(
          (arg: string, index: number) => (
            <div
              key={arg + index}
              className="flex items-center gap-2 text-[13px]"
            >
              <span className="shrink-0 tabular-nums">
                {String(index).padStart(2, "0")}.
              </span>
              <div className="flex items-center gap-2">
                <MultiFormatViewer
                  view="auto"
                  includeNum={
                    index === 0 ? undefined : "auto"
                  }
                  value={arg}
                />
                <span className="text-muted-foreground">
                  {Buffer.from(arg, "base64").length} bytes
                </span>
              </div>
            </div>
          ),
        )}
      </div>
    </div>
  );
}

export default LogicSigArgs;
