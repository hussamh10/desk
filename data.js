// The built-in projects of a new desk. Every other project is added on the desk and kept in edits.json (layout.added).
// This is JSON after "window.DESK =": server.py, catchup.py and daylog.py read it as JSON.
// server.py fills in the folders ("dir") of the two built-in projects when it serves this file (see builtin_data()).
window.DESK = {
 "snapshot": "",
 "areas": [
  "Projects",
  "Other"
 ],
 "projects": [
  {
   "id": "agent-desk",
   "area": "Other",
   "name": "Agent Desk",
   "dir": "",
   "age": "now",
   "status": "The desk itself. Open a session here to change how your desk works.",
   "overview": [],
   "threads": [],
   "unfiled": []
  },
  {
   "id": "scratch",
   "area": "Other",
   "name": "Scratch",
   "dir": "",
   "age": "now",
   "status": "A folder for quick sessions that belong to no project.",
   "overview": [],
   "threads": [],
   "unfiled": []
  }
 ]
};
