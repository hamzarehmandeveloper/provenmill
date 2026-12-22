import unittest

from app.paginate import paginate


class Paginate(unittest.TestCase):
    def test_describes_the_first_middle_and_last_page(self):
        first, middle, last = (paginate(45, page, 20) for page in (1, 2, 3))
        self.assertEqual(first, {"start": 0, "pages": 3, "has_next": True, "has_previous": False})
        self.assertEqual(middle, {"start": 20, "pages": 3, "has_next": True, "has_previous": True})
        self.assertEqual(last, {"start": 40, "pages": 3, "has_next": False, "has_previous": True})

    def test_accepts_the_smallest_page_and_size_and_nothing_below(self):
        self.assertEqual(paginate(1, 1, 1)["pages"], 1)
        for page, size in ((0, 20), (1, 0)):
            with self.assertRaises(ValueError):
                paginate(45, page, size)


if __name__ == "__main__":
    unittest.main()
