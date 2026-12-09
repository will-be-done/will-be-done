export default function reportWebVitals(onPerfEntry: () => void) {
  void import("web-vitals").then(
    ({ onCLS, onINP, onFCP, onLCP, onTTFB }) => {
      onCLS(onPerfEntry);
      onINP(onPerfEntry);
      onFCP(onPerfEntry);
      onLCP(onPerfEntry);
      onTTFB(onPerfEntry);
    },
    () => {
      // Metrics are optional when the chunk cannot load.
    },
  );
}
