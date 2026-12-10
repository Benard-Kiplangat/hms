export const DEPARTMENTS = [
  { key: "freezer", name: "Deep Freezer" },
  { key: "butchery", name: "Butchery" },
  { key: "kitchen", name: "Kitchen" },
];

export const DEPARTMENT_KEYS = DEPARTMENTS.map(({ key }) => key);

export const getDepartmentName = (key) =>
  DEPARTMENTS.find((department) => department.key === key)?.name || key;
