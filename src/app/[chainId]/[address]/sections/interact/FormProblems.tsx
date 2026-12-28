"use client";

import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useState } from "react";

/**
 * Problems that the form values alone do not show. The values hold only text that the ABI encoder can use (or
 * nothing), so a field whose text cannot become a value ("1.5.5" tokens) keeps the text itself, stores an
 * empty value, and reports "wrong". A field that cannot take a value yet reports "locked". The form does not
 * send while any problem is reported.
 */
export type FieldProblem = "wrong" | "locked";

type Report = (id: string, problem: FieldProblem | null) => void;

const ReportContext = createContext<Report>(() => undefined);

/** Reports the problem of one field, as long as the field is on the page. */
export function useReportProblem(problem: FieldProblem | null) {
  const id = useId();
  const report = useContext(ReportContext);
  // Before the browser paints: there is no moment in which the form looks complete and is not
  useLayoutEffect(() => {
    report(id, problem);
    return () => report(id, null);
  }, [report, id, problem]);
}

export interface FieldProblems {
  wrong: number;
  locked: number;
}

/**
 * Collects the problems of the fields inside <Provider>. Nested collectors (a struct inside the form) count
 * their own fields and pass the reports on to the outer one.
 */
export function useFieldProblems(): [FieldProblems, Report] {
  const outer = useContext(ReportContext);
  const [problems, setProblems] = useState<Record<string, FieldProblem>>({});
  const report = useCallback<Report>(
    (id, problem) => {
      outer(id, problem);
      setProblems((current) => {
        if ((current[id] ?? null) === problem) return current;
        const next = { ...current };
        if (problem) next[id] = problem;
        else delete next[id];
        return next;
      });
    },
    [outer]
  );
  const counts = useMemo(() => {
    const all = Object.values(problems);
    return {
      wrong: all.filter((problem) => problem === "wrong").length,
      locked: all.filter((problem) => problem === "locked").length,
    };
  }, [problems]);
  return [counts, report];
}

export const FieldProblemsProvider = ReportContext.Provider;
